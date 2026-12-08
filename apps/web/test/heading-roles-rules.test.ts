/**
 * A heading's face follows its role, not its tag. A 20px card title was condensed as a Lab h2 and wide
 * as a Legend h3, and a quiz question (34px) outranked the 20px title of the panel it sat in.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  conditionalBlocks,
  conditionsOf,
  declarationsOf,
  withMedia,
} from '../../../packages/ui/test/support/css-math.ts';

const sheet = (name: string): string =>
  readFileSync(new URL(`../src/styles/${name}.css`, import.meta.url), 'utf8').replace(
    /\/\*[\s\S]*?\*\//gu,
    '',
  );

/** `selector`'s declarations when exactly `conditions` hold, none meaning every width; later ones win. */
function declarations(css: string, selector: string, ...conditions: readonly string[]): Map<string, string> {
  const found = declarationsOf(withMedia(css, ...conditions), selector);
  assert.ok(found.size > 0, `no rule for ${selector}`);
  return found;
}

/** The face every 20px card and panel title takes: `.prl-panel__title` in components.css. */
const DISPLAY_FACE = { family: 'var(--prl-font-display)', stretch: 'var(--prl-stretch-display)' };

describe('card titles across the Lab family', () => {
  for (const [file, selector] of [
    ['lab', '.prl-lab-card__title'],
    ['legends', '.prl-legend-card .prl-legend-identity__archetype'],
  ] as const) {
    it(`${selector} takes the display face, as a panel title does`, () => {
      const rule = declarations(sheet(file), selector);
      assert.equal(rule.get('font-family'), DISPLAY_FACE.family);
      assert.equal(rule.get('font-stretch'), DISPLAY_FACE.stretch);
    });
  }
});

describe('the quiz question', () => {
  it('sits one step under its panel title at every width, not above it', () => {
    const learn = sheet('learn');
    const queries = conditionsOf(learn);
    assert.ok(queries.length > 0, 'learn.css has no conditions to read');
    assert.ok(
      queries.some((query) => query.startsWith('@container')),
      'read no container query, so a container-scoped override would go unseen',
    );
    // Each condition is applied alone, so one nested in another would never be read.
    const topLevel = conditionalBlocks(learn).filter((block) => block.body !== '');
    assert.deepEqual(
      queries,
      [...new Set(topLevel.map((block) => block.condition))],
      'a condition is nested',
    );
    for (const query of [undefined, ...queries]) {
      const heading = declarations(
        learn,
        '.prl-learn-quiz__heading',
        ...(query === undefined ? [] : [query]),
      );
      assert.equal(heading.get('font-size'), 'var(--prl-type-body-lg)', `under ${query ?? 'no query'}`);
      assert.equal(heading.get('font-weight'), 'var(--prl-weight-semibold)', `under ${query ?? 'no query'}`);
    }
  });
});

describe('the lesson meta chips', () => {
  const learn = sheet('learn');
  for (const row of ['.prl-learn-entry__chips', '.prl-learn-lesson__chips', '.prl-learn-glossary__topics']) {
    it(`${row} draws its neutral chips with the quiet hairline`, () => {
      const chip = declarations(learn, `${row} .prl-chip[data-tone="neutral"]`);
      assert.equal(chip.get('border-color'), 'var(--prl-line)');
    });
  }

  for (const row of ['.prl-learn-entry__chips', '.prl-learn-lesson__chips']) {
    it(`${row} sets its chips apart and clear of the summary above it`, () => {
      const rule = declarations(learn, row);
      assert.equal(rule.get('gap'), 'var(--prl-space-3)');
      assert.equal(rule.get('margin-block-start'), 'var(--prl-space-2)');
    });
  }
});

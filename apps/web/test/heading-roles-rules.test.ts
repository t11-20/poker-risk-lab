/**
 * A heading's face follows its role, not its tag. A 20px card title was condensed as a Lab h2 and wide
 * as a Legend h3, and a quiz question (34px) outranked the 20px title of the panel it sat in.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const sheet = (name: string): string =>
  readFileSync(new URL(`../src/styles/${name}.css`, import.meta.url), 'utf8').replace(
    /\/\*[\s\S]*?\*\//gu,
    '',
  );

/** `css` with every at-rule block removed, so only rules that apply at every size remain. */
function topLevel(css: string): string {
  let out = css;
  for (let head = out.indexOf('@'); head >= 0; head = out.indexOf('@')) {
    let depth = 0;
    let end = out.indexOf('{', head);
    do {
      if (out[end] === '{') depth += 1;
      if (out[end] === '}') depth -= 1;
      end += 1;
    } while (depth > 0 && end < out.length);
    out = out.slice(0, head) + out.slice(end);
  }
  return out;
}

/** Every declaration of every top-level rule whose selector list contains exactly `selector`. */
function declarations(css: string, selector: string): Map<string, string> {
  const found = new Map<string, string>();
  let matched = 0;
  for (const [, list = '', body = ''] of topLevel(css).matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
    if (!list.split(',').some((part) => part.trim() === selector)) continue;
    matched += 1;
    for (const declaration of body.split(';')) {
      const [property = '', ...value] = declaration.split(':');
      if (value.length > 0) found.set(property.trim(), value.join(':').trim());
    }
  }
  assert.ok(matched > 0, `no top-level rule for ${selector}`);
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
  it('sits one step under its panel title, not above it', () => {
    const heading = declarations(sheet('learn'), '.prl-learn-quiz__heading');
    assert.equal(heading.get('font-size'), 'var(--prl-type-body-lg)');
    assert.equal(heading.get('font-weight'), 'var(--prl-weight-semibold)');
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

  it('sets the row clear of the summary above it', () => {
    const rule = declarations(learn, '.prl-learn-entry__chips');
    assert.equal(rule.get('margin-block-start'), 'var(--prl-space-2)');
  });
});

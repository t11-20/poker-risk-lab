/**
 * Learn and shell polish, held as the rules and markup that fixed each audited defect. `test:layout`
 * measures glyphs, not whether a row reads as one group, so these pin the shape of each fix.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const read = (...parts: readonly string[]): string => readFileSync(join(SRC, ...parts), 'utf8');
const strip = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//gu, '');
const style = (file: string): string => strip(read('styles', file));

/** The body of the first rule whose selector list is exactly `selector`, at any nesting depth. */
function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const match = new RegExp(`(?:^|\\n)\\s*${escaped} \\{([^}]*)\\}`, 'u').exec(css);
  assert.ok(match !== null, `no rule for ${selector}`);
  return match[1] ?? '';
}

/** The body of each block opened by `opener`, braces balanced. */
function blocks(css: string, opener: string): string[] {
  const bodies: string[] = [];
  for (let at = css.indexOf(`${opener} {`); at >= 0; at = css.indexOf(`${opener} {`, at + 1)) {
    const open = css.indexOf('{', at);
    let depth = 0;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}' && --depth === 0) {
        bodies.push(css.slice(open + 1, i));
        break;
      }
    }
  }
  assert.ok(bodies.length > 0, `no "${opener}" block`);
  return bodies;
}

describe('prerequisite rows (learn-01)', () => {
  const learnCss = style('learn.css');
  const pages = [read('app', 'learn', 'page.tsx'), read('app', 'learn', '[lessonId]', 'page.tsx')];

  it('hangs the label in its own column, so a wrapped link starts under the first link', () => {
    const row = rule(learnCss, '.prl-learn-entry__prereq,\n.prl-learn-lesson__prereq');
    assert.match(row, /display: grid;/u);
    assert.match(row, /grid-template-columns: max-content minmax\(0, 1fr\);/u);
    assert.match(
      rule(learnCss, '.prl-learn-entry__prereq > .prl-label,\n.prl-learn-lesson__prereq > .prl-label'),
      /min-block-size: var\(--prl-target-min\);/u,
    );
    assert.match(rule(learnCss, '.prl-learn-prereq__links'), /flex-wrap: wrap;/u);
  });

  it('puts the links in one wrapper and joins no comma to them, on the index and the lesson head', () => {
    for (const page of pages) {
      assert.match(page, /className="prl-learn-prereq__links"/u);
      assert.doesNotMatch(page, /prerequisites\.length - 1 \? '' : ','/u);
    }
  });

  it('stacks the links under the label where the label left a title 83px (360px, 200% text)', () => {
    const phone = blocks(learnCss, '@media (width < 20em)').join('\n');
    assert.match(
      rule(phone, '.prl-learn-entry__prereq,\n  .prl-learn-lesson__prereq'),
      /grid-template-columns: minmax\(0, 1fr\);/u,
    );
  });

  it('closes the row gap in "Terms this lesson uses", whose links are already 44px tall', () => {
    assert.match(rule(learnCss, '.prl-learn-terms__list'), /row-gap: 0;/u);
  });
});

describe('a calculator on a phone (learn-02)', () => {
  const learnCss = style('learn.css');
  // Read inside each test, so a missing block fails every test rather than the suite's collection.
  const phone = (): string => blocks(learnCss, '@media (20em <= width < 37.5em)').join('\n');

  it('drops the calculator and its inputs box to 12px insets between 320px and 600px', () => {
    assert.match(
      rule(phone(), '.prl-learn-calc,\n  .prl-learn-calc .prl-learn-calc__inputs'),
      /padding-inline: var\(--prl-space-5\);/u,
    );
  });

  it('keeps only the dashed top and bottom rules of the assumptions box there', () => {
    const box = rule(phone(), '.prl-learn-calc .prl-assumptions');
    assert.match(box, /padding-inline: 0;/u);
    assert.match(box, /border-inline: 0;/u);
    assert.doesNotMatch(box, /border-block/u);
  });

  it('leaves 360px at 200% text to the tighter 20em rule in components.css', () => {
    // A 12px inset there would be 24px at 200% text, wider than the 12px components.css gives.
    assert.doesNotMatch(blocks(learnCss, '@media (width < 37.5em)').join('\n'), /prl-learn-calc/u);
  });
});

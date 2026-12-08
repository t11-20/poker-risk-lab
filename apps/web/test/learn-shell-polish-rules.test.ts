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

describe('a checked quiz answer (learn-03)', () => {
  const learnCss = style('learn.css');
  const runner = read('components', 'QuizRunner.tsx');
  const WRONG_PICK =
    '.prl-learn-quiz__option[data-answered="true"]:not([data-lesson-answer]):has(.prl-choice__control:checked)';

  it('marks each option answered, and the lesson’s answer as such, once Check answer is pressed', () => {
    assert.match(runner, /data-answered=\{answered \? 'true' : undefined\}/u);
    assert.match(runner, /data-lesson-answer=\{answered && isLessonAnswer \? 'true' : undefined\}/u);
    // The text cue stays: the lesson's answer is named, not only coloured.
    assert.match(runner, /tone="accent">\s*the answer this lesson gives\s*<\/Chip>/u);
  });

  it('moves the accent edge to the lesson’s answer, inset so nothing shifts', () => {
    const answer = rule(learnCss, '.prl-learn-quiz__option[data-lesson-answer="true"]');
    assert.match(answer, /border-color: var\(--prl-accent-edge\);/u);
    assert.match(answer, /outline: 1px solid var\(--prl-accent-edge\);/u);
    assert.match(answer, /outline-offset: calc\(-1 \* var\(--prl-space-1\)\);/u);
  });

  it('takes the accent edge off a pick that is not the lesson’s answer', () => {
    assert.match(rule(learnCss, WRONG_PICK), /border-color: var\(--prl-line-strong\);/u);
  });

  it('restates both in forced colours, with a wider border in place of the outline', () => {
    const forced = blocks(learnCss, '@media (forced-colors: active)').join('\n');
    const answer = rule(forced, '.prl-learn-quiz__option[data-lesson-answer="true"]');
    assert.match(answer, /border-color: Highlight;/u);
    assert.match(answer, /border-width: var\(--prl-focus-width\);/u);
    assert.doesNotMatch(rule(forced, WRONG_PICK), /Highlight/u);
  });
});

describe('home: the "Three ways in" titles (learn-05)', () => {
  it('sets each card title a step below the section heading, not at its size and heavier', () => {
    const homeCss = style('home.css');
    const title = rule(homeCss, '.prl-home__way-title');
    const section = rule(homeCss, '.prl-home__section-title');
    assert.match(title, /font-size: var\(--prl-type-heading\);/u);
    assert.match(title, /font-weight: var\(--prl-weight-bold\);/u);
    assert.match(section, /font-size: var\(--prl-type-display-3\);/u);
  });
});

describe('the units note (learn-06)', () => {
  const navCss = style('nav.css');
  const NOTE = '.prl-shell__units .prl-units__note';

  it('hangs below the bar’s bottom edge from the pill, at and above 860px', () => {
    assert.match(
      rule(navCss, NOTE),
      /inset-block-start: calc\(100% \+ var\(--prl-pillbar-pad-block\) \+ var\(--prl-space-4\)\);/u,
    );
  });

  it('hangs below the header itself under 860px, however many rows the bar has', () => {
    const narrow = blocks(navCss, '@media (width < 53.75em)').join('\n');
    assert.match(rule(narrow, NOTE), /inset-block-start: calc\(100% \+ var\(--prl-space-4\)\);/u);
  });
});

describe('the mobile menu’s current destination (learn-08)', () => {
  const globals = strip(read('app', 'globals.css'));

  it('insets every row by the accent bar plus its padding, so the current label does not jog right', () => {
    assert.match(
      rule(globals, '.prl-sheet__link'),
      /padding-inline-start: calc\(var\(--prl-space-1\) \+ var\(--prl-space-5\)\);/u,
    );
    const current = rule(globals, '.prl-sheet__link[aria-current="page"]');
    assert.match(current, /border-inline-start: var\(--prl-space-1\) solid var\(--prl-accent-edge\);/u);
    assert.match(current, /padding-inline-start: var\(--prl-space-5\);/u);
  });
});

describe('the 404 (learn-09)', () => {
  const page = read('app', 'not-found.tsx');
  const navCss = style('nav.css');

  it('offers one main action above its list', () => {
    const action = page.indexOf('className="prl-btn prl-btn--primary prl-btn--md" href="/"');
    assert.ok(action > 0, 'no primary link to the home page');
    assert.ok(action < page.indexOf('<nav aria-label="All sections">'), 'the action is below the list');
  });

  it('uses its own list, not the footer’s, with each name larger than its description', () => {
    assert.doesNotMatch(page, /prl-footer__/u);
    const link = rule(navCss, '.prl-notfound__link');
    assert.match(link, /font-size: var\(--prl-type-heading\);/u);
    assert.match(link, /min-height: var\(--prl-target-min\);/u);
    assert.match(rule(navCss, '.prl-notfound__summary'), /font-size: var\(--prl-type-body-sm\);/u);
  });
});

describe('the glossary with nothing matching (learn-10)', () => {
  const browser = read('components', 'GlossaryBrowser.tsx');
  const learnCss = style('learn.css');

  it('offers a way out in the empty state itself', () => {
    const empty = /<div className="prl-empty">[\s\S]*?<\/div>/u.exec(browser)?.[0] ?? '';
    assert.match(empty, /<Button variant="secondary" onClick=\{clearFilters\}>\s*Clear search and topic/u);
  });

  it('clears both filters and puts focus on the search, since the button unmounts itself', () => {
    const handler = /const clearFilters = \(\): void => \{[\s\S]*?\n {2}\};/u.exec(browser)?.[0] ?? '';
    assert.match(handler, /setQuery\(''\);/u);
    assert.match(handler, /setTopic\(''\);/u);
    assert.match(handler, /search\.current\?\.focus\(\)/u);
    assert.match(browser, /id="glossary-search"\s*ref=\{search\}/u);
  });

  it('caps the box near its text and lets no paragraph margin unbalance it', () => {
    assert.match(
      rule(learnCss, '.prl-learn-glossary .prl-empty'),
      /max-inline-size: calc\(var\(--prl-measure\) \+ 2 \* var\(--prl-space-9\)\);/u,
    );
    assert.match(rule(learnCss, '.prl-learn-glossary .prl-empty > p'), /margin: 0;/u);
  });
});

describe('the legal pages’ layout (learn-11)', () => {
  const legalCss = style('legal.css');

  it('lets the document body fill the page head’s column, so their edges meet', () => {
    assert.match(rule(legalCss, '.prl-legal'), /max-width: none;/u);
  });

  it('sets each metadata label on its value on a phone, with the space between pairs', () => {
    const phone = blocks(legalCss, '@media (width < 37.5em)').join('\n');
    assert.match(rule(phone, '.prl-legal__meta'), /row-gap: 0;/u);
    assert.match(rule(phone, '.prl-legal__meta dd'), /margin-block-end: var\(--prl-space-5\);/u);
    assert.match(rule(phone, '.prl-legal__meta dd:last-of-type'), /margin-block-end: 0;/u);
  });
});

describe('the age check’s action row (play-12)', () => {
  it('starts a row that leads with a text link at the prose’s edge', () => {
    const legalCss = style('legal.css');
    const row = rule(legalCss, '.prl-btn-row:has(> .prl-gate__link:first-child)');
    assert.match(row, /margin-inline-start: calc\(-1 \* var\(--prl-space-5\)\);/u);
    // The pull is the link's own padding, so the ink lands on the edge and the target stays whole.
    assert.match(rule(legalCss, '.prl-gate__link'), /padding-inline: var\(--prl-space-5\);/u);
  });
});

describe('cards in a lesson calculator (learn skeptic, missed item 1)', () => {
  const calc = read('components', 'LiveCalculation.tsx');
  const learnCss = style('learn.css');

  it('draws the input cards and the out lists at md, where a 32px card’s index was 5px tall', () => {
    const rows = calc.match(/<CardRow[\s\S]*?\/>/gu) ?? [];
    assert.ok(rows.length >= 2, 'a sweep of nothing is not a pass');
    for (const row of rows) assert.match(row, /size="md"/u);
  });

  it('lets three card inputs size their tracks to the cards, so a board is not wrapped in an equal third', () => {
    const wide = blocks(learnCss, '@container prl-learn-calc (width >= 29.125rem)').join('\n');
    const row = rule(wide, '.prl-learn-calc__inputs[data-inputs="3"]:has(.prl-learn-calc__input-cards)');
    assert.match(row, /grid-template-columns: repeat\(3, auto\);/u);
  });
});

describe('follow-ups measured on the running build', () => {
  it('keeps an out bucket’s lines together beside a taller bucket (cards at md, 1440)', () => {
    assert.match(rule(style('learn.css'), '.prl-learn-calc .prl-outs__bucket'), /align-content: start;/u);
  });

  it('keeps the legal pages’ lists at the measure now the body is as wide as the head (learn-11)', () => {
    assert.match(
      rule(style('legal.css'), '.prl-legal :is(ul, ol, dl):not(.prl-legal__meta)'),
      /max-width: var\(--prl-measure\);/u,
    );
  });
});

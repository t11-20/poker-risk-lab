/**
 * Layout defects on the Legends pages, held as the rules that fixed them. `test:layout` measures
 * glyphs, and nothing in these overlaps or clips: a trait's "of 1" wrapping alone at 360px, two
 * difficulty options beside an empty cell at 768px, and a radio centred on the description.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  atRuleBodies,
  declarationsOf,
  ruleValue,
  withMedia,
} from '../../../packages/ui/test/support/css-math.ts';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const css = readFileSync(join(SRC, 'styles', 'legends.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');
const traitBars = readFileSync(join(SRC, 'components', 'TraitBars.tsx'), 'utf8');
const legendCard = readFileSync(join(SRC, 'components', 'LegendCard.tsx'), 'utf8');
const postHand = readFileSync(join(SRC, 'components', 'PostHandComparison.tsx'), 'utf8');
const comparePage = readFileSync(join(SRC, 'app', 'legends', 'compare', 'page.tsx'), 'utf8');
const tokens = readFileSync(
  join(SRC, '..', '..', '..', 'packages', 'ui', 'src', 'styles', 'tokens.css'),
  'utf8',
);

it('keeps the action weights and trait figures within the prose measure', () => {
  for (const selector of ['.prl-legend-dist', '.prl-legend-contrast__list']) {
    assert.equal(declarationsOf(withMedia(css), selector).get('max-inline-size'), 'var(--prl-measure)');
  }
});

it('gives the hand-review caveats one column by default and two on wide screens', () => {
  const caveats = '.prl-legend-decision__caveats';
  const narrow = declarationsOf(withMedia(css), caveats);
  assert.equal(narrow.get('display'), 'grid');
  assert.equal(narrow.get('grid-template-columns'), 'minmax(0, 1fr)');
  const wide = withMedia(css, '(min-width: 64em)');
  assert.equal(declarationsOf(wide, caveats).get('grid-template-columns'), 'repeat(2, minmax(0, 1fr))');
  assert.equal(declarationsOf(wide, `${caveats} > *`).get('max-inline-size'), 'none');
});

it('shares the same condensed profile-name style in comparisons and profile contrasts', () => {
  const profile = readFileSync(join(SRC, 'app', 'legends', '[profileId]', 'page.tsx'), 'utf8');
  assert.match(comparePage, /<h3 className="prl-legend-identity__archetype prl-legend-profile-name">/u);
  assert.match(profile, /<h3 className="prl-legend-contrast__title prl-legend-profile-name">/u);
  const name = declarationsOf(withMedia(css), '.prl-legend-profile-name');
  assert.equal(name.get('font-family'), 'var(--prl-font-display)');
  assert.equal(name.get('font-stretch'), 'var(--prl-stretch-display)');
  assert.equal(name.get('font-size'), 'var(--prl-type-body-lg)');
});

/** A `calc()` of `--prl-space-*` tokens, sums and products only, in rem. */
function rem(expression: string): number {
  const resolved = expression.replace(/var\((--prl-space-\d+)\)/gu, (_, name: string) => {
    const value = new RegExp(`${name}: ([\\d.]+)rem;`, 'u').exec(tokens)?.[1];
    assert.ok(value !== undefined, `no rem value for ${name} in tokens.css`);
    return value;
  });
  const sum = /^calc\(([\d.\s+*]+)\)$/u.exec(resolved)?.[1];
  assert.ok(sum !== undefined, `not a sum of space tokens: ${expression}`);
  return sum
    .split('+')
    .map((term) => term.split('*').reduce((product, factor) => product * Number(factor), 1))
    .reduce((total, term) => total + term, 0);
}

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const match = new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`, 'u').exec(css);
  assert.ok(match !== null, `no rule for ${selector} in legends.css`);
  return match[1] ?? '';
}

describe('legends layout rules', () => {
  it('a trait figure and its "of 1" are one unit that does not wrap apart', () => {
    assert.match(
      traitBars,
      /<span className="prl-legend-traits__figure">\s*<span className="prl-legend-traits__value">[\s\S]*?<span className="prl-label">of 1<\/span>\s*<\/span>/u,
    );
    const figure = rule('.prl-legend-traits__figure');
    assert.match(figure, /white-space: nowrap/u);
    assert.match(figure, /flex: 0 0 auto/u);
  });

  it('the difficulty options are three across or one column, decided by the picker’s own width', () => {
    assert.match(rule('.prl-legend-difficulty'), /container: prl-legend-difficulty \/ inline-size/u);
    assert.match(
      css,
      /@container prl-legend-difficulty \(width < 46\.5rem\) \{\s*\.prl-legend-difficulty__options \{\s*grid-template-columns: minmax\(0, 1fr\);/u,
    );
  });

  it('the radio sits on the row of the option’s name, not across the description', () => {
    const control = rule('.prl-legend-difficulty__control');
    assert.match(control, /grid-row: 1;/u);
    assert.doesNotMatch(control, /span 2/u);
  });

  /* At 360px the picker was 849px; `legends.css` records the alternatives measured and turned down. */
  describe('on a phone only the ticked difficulty shows its description', () => {
    const picker = readFileSync(join(SRC, 'components', 'DifficultyPicker.tsx'), 'utf8');
    const PHONE = /@media \(width < 37\.5em\) \{([\s\S]*?)\n\}/gu;
    const phoneBlocks = [...css.matchAll(PHONE)].map((match) => match[1] ?? '');
    const UNTICKED =
      '.prl-legend-difficulty__option:not(:has(.prl-legend-difficulty__control:checked))\n' +
      '    > .prl-legend-difficulty__description {';

    function untickedRule(): string {
      assert.ok(phoneBlocks.length > 0, 'no `@media (width < 37.5em)` block in legends.css');
      for (const block of phoneBlocks) {
        const at = block.indexOf(UNTICKED);
        if (at >= 0) return block.slice(at + UNTICKED.length, block.indexOf('}', at));
      }
      assert.fail('no phone rule for the description of an option whose radio is not checked');
    }

    it('hides it with the visually-hidden idiom, so it stays in the radio’s accessible name', () => {
      const declarations = untickedRule();
      assert.match(declarations, /clip-path: inset\(50%\);/u);
      assert.match(declarations, /position: absolute;/u);
      assert.match(declarations, /width: 1px;/u);
      assert.doesNotMatch(declarations, /display: none|visibility: hidden/u);
    });

    it('the label still wraps the description, which is what puts it in the name', () => {
      assert.match(
        picker,
        /<label className="prl-legend-difficulty__option"[\s\S]*?<p className="prl-legend-difficulty__description">[\s\S]*?<\/label>/u,
      );
    });

    it('the Coach chip is never hidden: every option shows what it does to the Coach', () => {
      assert.ok(phoneBlocks.length > 0, 'no `@media (width < 37.5em)` block in legends.css');
      for (const block of phoneBlocks) {
        const hides = /([^{}]*)\{[^}]*(?:clip-path|display: none)[^}]*\}/gu;
        for (const [, selector] of block.matchAll(hides)) {
          assert.doesNotMatch(selector ?? '', /__coach/u, `phone rule hides the Coach chip: ${selector}`);
        }
      }
    });

    it('the 1px box is positioned inside its own option, not against the page', () => {
      assert.ok(
        phoneBlocks.some((block) =>
          /\.prl-legend-difficulty__option \{[^}]*position: relative;/u.test(block),
        ),
      );
    });
  });

  it('the card grid takes two columns at tablet width', () => {
    assert.match(
      css,
      /@media \(45em <= width < 56\.25em\) \{\s*\.prl-legend-grid \{\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/u,
    );
  });

  it('a card shares its row lines with its neighbours, one line per child, so the actions align', () => {
    const card = rule('.prl-legend-grid > .prl-legend-card');
    assert.match(card, /grid-template-rows: subgrid;/u);
    const span = Number(/grid-row: span (\d+);/u.exec(card)?.[1]);
    const body =
      /<article className=\{cx\('prl-legend-card', className\)\}>\n([\s\S]*?)\n {4}<\/article>/u.exec(
        legendCard,
      )?.[1];
    assert.ok(body !== undefined, 'no card article in LegendCard.tsx');
    const children = body.split('\n').filter((line) => /^ {6}<[A-Za-z]/u.test(line));
    assert.equal(children.length, span, `LegendCard has ${children.length} children and spans ${span} rows`);
  });

  it('a hand-review step fills only the box of the side that acted (REGRESSION)', () => {
    const action = '.prl-legend-action';
    const empty = '.prl-legend-action:has(.prl-legend-action__none)';
    for (const media of [[], ['(forced-colors: active)']]) {
      const sheet = withMedia(css, ...media);
      const filled = declarationsOf(sheet, action);
      const inactive = declarationsOf(sheet, action, empty);
      assert.match(filled.get('border') ?? '', /\bsolid\b/u);
      assert.equal(inactive.get('background-color'), 'transparent');
      assert.equal(inactive.get('border-style'), 'none', 'forced colours can repaint a transparent border');
    }
    assert.match(postHand, /<span className="prl-legend-action__none">Not your decision<\/span>/u);
    assert.match(postHand, /<span className="prl-legend-action__none">Not the model's decision<\/span>/u);
  });

  it('side by side, outcome panels hug their content and the wall spans the row (REGRESSION)', () => {
    const wide =
      /@media \(min-width: 56\.25em\) \{\s*\.prl-legend-outcome \{([^}]*)\}\s*\.prl-legend-outcome__wall \{([^}]*)\}/u.exec(
        css,
      );
    assert.ok(wide !== null, 'no side-by-side outcome block');
    assert.match(wide[1] ?? '', /align-items: start;/u);
    assert.match(wide[2] ?? '', /align-self: stretch;/u);
  });

  it('two-column cards put the name under the sigil, so a name has the card’s width', () => {
    assert.match(
      css,
      /@media \(45em <= width < 56\.25em\) \{\s*\.prl-legend-grid \.prl-legend-identity \{\s*flex-direction: column;/u,
    );
  });

  /* At 360px with 200% text the names beside the sigil had 96px in a card and 130px on a profile. */
  it('below 20em every identity puts the sigil above the names, in their reading order', () => {
    assert.match(
      css,
      /@media \(width < 20em\) \{\s*\.prl-legend-identity \{\s*flex-direction: column;\s*\}/u,
    );
    // The archetype heading before the attributed name is the guardrail, so nothing may reorder it.
    assert.doesNotMatch(css, /column-reverse|row-reverse|(?:^|[\s;{])order:/u);
  });

  /* At 360px with 200% text "Fundamentalist" was 282px at the heading size in a 198px card. */
  it('below 20em a card name is one step smaller and the card pads less, never a word broken', () => {
    const phone = [...css.matchAll(/@media \(width < 20em\) \{([\s\S]*?)\n\}/gu)].map((m) => m[1] ?? '');
    assert.ok(phone.length > 0, 'no `@media (width < 20em)` block in legends.css');
    const inside = (selector: string): string => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
      const bodies = phone.flatMap((b) => [
        ...b.matchAll(new RegExp(`\\n\\s*${escaped} \\{([^}]*)\\}`, 'gu')),
      ]);
      assert.ok(bodies.length > 0, `no rule for ${selector} below 20em`);
      return bodies.map((m) => m[1] ?? '').join('\n');
    };
    assert.match(
      inside('.prl-legend-card .prl-legend-identity__archetype'),
      /font-size: var\(--prl-type-body-lg\);/u,
    );
    // The class is also a hand review's h2, which must stay above its h3s; it keeps the heading size.
    assert.doesNotMatch(phone.join('\n'), /\n\s*\.prl-legend-identity__archetype \{/u);
    assert.match(inside('.prl-legend-card'), /padding-inline: var\(--prl-space-4\);/u);
    // Only a comparison choice may break a word, and only on a 300% phone narrower than "Fundamentals".
    const extreme = atRuleBodies(css, '@media (width < 10em)');
    assert.equal(ruleValue(extreme, '.prl-legend-picker__option', 'overflow-wrap'), 'anywhere');
    assert.equal(css.match(/overflow-wrap: anywhere|word-break: break-all/gu)?.length, 1);
  });

  /* At 360px with 200% text a padded disclaimer needed 260px of a compare column's 198px. */
  it('below 20em the nested frames pad less, after every wider rule that pads them', () => {
    const PHONE = '@media (width < 20em) {';
    const frames = '.prl-legend-column,\n  .prl-legend-decision,\n  .prl-legend-difficulty {';
    const at = css.lastIndexOf(frames);
    assert.ok(at > css.lastIndexOf(PHONE, at) && css.lastIndexOf(PHONE, at) >= 0, 'not inside a 20em block');
    const body = (head: string): string =>
      css.slice(css.indexOf(head, at), css.indexOf('}', css.indexOf(head, at)));
    assert.match(body(frames), /padding-inline: var\(--prl-space-4\);/u);
    assert.match(body('.prl-legend-disclaimers {'), /padding-inline: var\(--prl-space-5\);/u);
    assert.match(body('.prl-legend-picker__option {'), /padding-inline: var\(--prl-space-4\);/u);
    // Equal specificity, so the phone rule must come after the 37.5em one that pads the picker.
    const wider = /@media \(width < 37\.5em\) \{\s*\.prl-legend-difficulty \{\s*padding:/u.exec(css);
    assert.ok(wider !== null && wider.index < at, 'the 37.5em picker padding comes after the 20em one');
  });

  it('below 20em a contrast figure sits under its trait instead of beside it', () => {
    assert.match(
      css,
      /@media \(width < 20em\) \{\s*\.prl-legend-contrast__list \{\s*grid-template-columns: minmax\(0, 1fr\);/u,
    );
  });

  it('below 15rem the difficulty radio takes its own row, so "Educational" is not cut', () => {
    assert.match(
      css,
      /@container prl-legend-difficulty \(width < 15rem\) \{\s*\.prl-legend-difficulty__option \{\s*grid-template-columns: minmax\(0, 1fr\);/u,
    );
    // One track stretches the radio, which draws its dot in the middle of the option.
    assert.match(
      css,
      /@container prl-legend-difficulty \(width < 15rem\) \{[^@]*\.prl-legend-difficulty__control \{\s*justify-self: start;/u,
    );
  });

  /* Two plus one left a 250-290px hole at 600-834; the grids are 291px in a card and 707px on a profile. */
  it('the three-item grids are three across or one column, decided by their own width', () => {
    const shared = rule(
      '.prl-legend-card__metrics,\n.prl-legend-maths,\n.prl-legend-contrast:has(> :nth-child(3):last-child)',
    );
    assert.match(
      shared.replace(/\s+/gu, ' '),
      /repeat\( auto-fit, minmax\(min\(100%, max\(25%, \(var\(--prl-legend-thirds-at\) - 100%\) \* 999\)\), 1fr\) \)/u,
    );
    assert.match(
      shared,
      /--prl-legend-thirds-at: calc\(3 \* var\(--prl-legend-thirds-min\) \+ 2 \* var\(--prl-legend-thirds-gap\)\);/u,
    );
    for (const selector of ['.prl-legend-card__metrics', '.prl-legend-contrast', '.prl-legend-maths']) {
      const own = new RegExp(`\\}\\s*${selector.replace('.', '\\.')} \\{([^}]*)\\}`, 'u').exec(css)?.[1];
      assert.ok(own !== undefined, `no rule of its own for ${selector}`);
      assert.match(own, /--prl-legend-thirds-gap: var\(--prl-space-\d+\);/u, `${selector} sets no gap`);
      const floor = /--prl-legend-thirds-min: ([^;]+);/u.exec(own)?.[1];
      assert.ok(floor !== undefined, `${selector} sets no floor`);
      // "Three across once each clears about 160px": never a narrower floor than that.
      assert.ok(
        rem(floor.startsWith('calc(') ? floor : `calc(${floor})`) >= 10,
        `${selector} floor ${floor}`,
      );
      // Contrast keeps its own tracks as a fallback for any count but three; the rest never override.
      if (selector === '.prl-legend-contrast') continue;
      assert.doesNotMatch(
        own,
        /grid-template-columns|(?:^|\s)gap:/u,
        `${selector} overrides the shared tracks`,
      );
    }
  });

  it('a compare checkbox is wide enough for the longest name on one line', () => {
    assert.match(
      rule('.prl-legend-picker__options'),
      /minmax\(min\(100%, var\(--prl-legend-pick-min\)\), 1fr\)/u,
    );
    const floor = /--prl-legend-pick-min: (calc\([^;]+\));/u.exec(css)?.[1];
    assert.ok(floor !== undefined, 'no --prl-legend-pick-min');
    // 233px of "High-Variance Tournament Aggressor" at 14px, plus 47px of padding, border, box and gap.
    assert.ok(rem(floor) * 16 >= 233 + 47, `the floor is ${rem(floor) * 16}px`);
  });

  it('the "what would change it" lists are held to the measure', () => {
    for (const [name, source] of [
      ['compare', comparePage],
      ['PostHandComparison', postHand],
    ] as const) {
      assert.match(source, /What would (?:have )?changed? it<\/span>\s*<ul className="prl-prose">/u, name);
    }
  });

  it('the Coach’s lists take the measure on the Legends and review pages, not on /play', () => {
    const review = readFileSync(join(SRC, 'styles', 'review.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');
    for (const [name, sheet, page] of [
      ['legends.css', css, '.prl-legend-page'],
      ['review.css', review, '.prl-review-page'],
    ] as const) {
      const scoped = new RegExp(
        `\\n\\${page} :is\\(\\.prl-coach__list, \\.prl-uncertainty__limitations\\) \\{\\s*max-width: var\\(--prl-measure\\);`,
        'u',
      );
      assert.match(sheet, scoped, name);
    }
    // The Coach on /play is held, so the shared rules carry no cap of their own.
    const shared = readFileSync(
      join(SRC, '..', '..', '..', 'packages', 'ui', 'src', 'styles', 'components.css'),
      'utf8',
    ).replace(/\/\*[\s\S]*?\*\//gu, '');
    for (const selector of ['.prl-coach__list', '.prl-uncertainty__limitations']) {
      // Innermost rules at any depth, so a cap inside a media or container query is read too.
      const subject = new RegExp(`${selector.replace('.', '\\.')}(?![\\w-])[^\\s>+~]*$`, 'u');
      const rules = [...shared.matchAll(/([^{};]+)\{([^{}]*)\}/gu)].filter(([, head]) =>
        (head ?? '').split(',').some((part) => subject.test(part.trim())),
      );
      assert.ok(rules.length > 0, `components.css has no rule for ${selector}`);
      for (const [, , body] of rules) assert.doesNotMatch(body ?? '', /max-width|max-inline-size/u, selector);
    }
  });

  it('the hand-review card rows use the same size as the other boards', () => {
    assert.match(postHand, /label="Your cards"\s+size="md"/u);
    assert.match(postHand, /label="Community cards"\s+size="md"/u);
  });

  /* At 1440 a one-item disclaimer and the Provenance panel each sat in a 1,248px box around 550px of text. */
  describe('a box of capped prose is no wider than its prose', () => {
    const profilePage = readFileSync(join(SRC, 'app', 'legends', '[profileId]', 'page.tsx'), 'utf8');
    const cap = /max-inline-size: calc\(var\(--prl-measure\) \+ 2 \* \(var\(--prl-space-7\) \+ 1px\)\);/u;

    it('caps a disclaimer box at its prose and padding, but not the two-column one (REGRESSION)', () => {
      const box = rule('.prl-legend-disclaimers');
      assert.match(
        box,
        /padding: var\(--prl-space-6\) var\(--prl-space-7\);/u,
        'the cap assumes this padding',
      );
      assert.match(box, cap);
      assert.match(rule('.prl-legend-disclaimers--wide'), /max-inline-size: none;/u);
      assert.match(rule('.prl-legend-disclaimers__item'), /max-width: var\(--prl-measure\);/u);
    });

    it('asks for two columns only when a profile has two disclaimers to put in them (REGRESSION)', () => {
      assert.match(
        profilePage,
        /<ProfileDisclaimers\s+\{\.\.\.\(disclosure\.disclaimers\.length > 1 \? \{ className: 'prl-legend-disclaimers--wide' \}/u,
      );
    });

    it('caps the Provenance panel the same way (REGRESSION)', () => {
      assert.match(profilePage, /<Panel\s+className="prl-legend-provenance"\s+eyebrow="Provenance"/u);
      assert.match(rule('.prl-legend-provenance'), cap);
    });
  });
});

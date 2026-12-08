/**
 * Shared components that rendered differently by where they sat: a panel title's face followed its tag,
 * the select's platform arrow sat in the capsule's curve, an empty box ran the page's width, the Coach's
 * jump links read as captions, and the uncertainty chip dropped the chip's own layout.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { declarationsOf, evaluateCss, mediaBlocks, withMedia } from './support/css-math.ts';

const css = readFileSync(new URL('../src/styles/components.css', import.meta.url), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);

/** Later declarations win, as they do for selectors of equal specificity. */
function cascaded(sheet: string, ...selectors: readonly string[]): Map<string, string> {
  const declarations = declarationsOf(sheet, ...selectors);
  assert.ok(declarations.size > 0, `no rule for ${selectors.join(', ')}`);
  return declarations;
}

const everySize = withMedia(css);
const tokenSheet = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');
/** The root tokens with `rem` dropped: the space scale is all rem, so lengths come out in rem. */
const remTokens = new Map(
  [...declarationsOf(withMedia(tokenSheet.replace(/\/\*[\s\S]*?\*\//g, '')), ':root')].map(
    ([name, value]) => [name, value.replace(/(\d*\.?\d+)rem/gu, '$1')],
  ),
);
const rem = (value: string): number => evaluateCss(value, remTokens);

describe('a panel title', () => {
  it('takes the display face whatever its heading level, so an h3 title matches an h2 one', () => {
    const title = cascaded(everySize, '.prl-panel__title');
    assert.equal(title.get('font-family'), 'var(--prl-font-display)');
    assert.equal(title.get('font-stretch'), 'var(--prl-stretch-display)');
  });
});

describe('a select', () => {
  const select = cascaded(everySize, '.prl-select');

  it('draws its own caret inside the end padding, not the platform arrow in the curve', () => {
    assert.equal(select.get('appearance'), 'none');
    // The stop order is the shape: the 45deg tile is lit below its diagonal, the 135deg tile above it.
    assert.equal(
      select.get('background-image'),
      'linear-gradient(45deg, transparent 50%, currentColor 50%), ' +
        'linear-gradient(135deg, currentColor 50%, transparent 50%)',
    );
    assert.equal(select.get('background-repeat'), 'no-repeat');
  });

  it('sets the caret at the end, two tiles meeting in a point, clear of the text and the curve', () => {
    const size = select.get('background-size') ?? '';
    const tile = /^(var\(--prl-space-\d+\)) \1$/u.exec(size)?.[1];
    assert.ok(tile !== undefined, `the caret tiles are not square: ${size}`);
    const position = select.get('background-position') ?? '';
    const inset =
      /^right calc\((var\(--prl-space-\d+\)) \+ (var\(--prl-space-\d+\))\) center, right \1 center$/u.exec(
        position,
      );
    assert.ok(
      inset !== null && inset[2] === tile,
      `the halves are not one tile apart at the end: ${position}`,
    );
    const inner = rem(`calc(${inset[1]} + 2 * ${tile})`);
    const end = rem(select.get('padding-inline-end') ?? '');
    // Chrome's own arrow sat 4px from the border, in the curve; the text needs a gap before the caret.
    assert.ok(rem(inset[1] ?? '') * 16 > 4, `the caret is ${rem(inset[1] ?? '') * 16}px from the border`);
    assert.ok((end - inner) * 16 >= 4, `the caret ends ${(end - inner) * 16}px before the text`);
  });

  it('hands the arrow back to the platform in forced colours, where a gradient is dropped', () => {
    const blocks = mediaBlocks(css).filter((block) => block.prelude === '(forced-colors: active)');
    assert.ok(
      blocks.some((block) => /\.prl-select\s*\{/u.test(block.body)),
      'no forced-colours select rule',
    );
    // The whole sheet in source order, so a block placed before the base rule loses to it, as in Chrome.
    const forced = cascaded(withMedia(css, '(forced-colors: active)'), '.prl-select');
    assert.equal(forced.get('appearance'), 'auto');
    assert.equal(forced.get('background-image'), 'none');
    assert.equal(forced.get('padding-inline-end'), 'var(--prl-space-6)');
  });
});

describe('an empty state', () => {
  it('is capped at the measure plus its padding, as `.prl-error` is', () => {
    const empty = cascaded(everySize, '.prl-empty');
    assert.equal(empty.get('max-width'), 'calc(var(--prl-measure) + 2 * var(--prl-space-9))');
  });

  it('drops the last paragraph margin, which a grid does not collapse', () => {
    assert.equal(cascaded(everySize, '.prl-empty > :last-child').get('margin-block-end'), '0');
  });
});

describe('an analysis box', () => {
  // Full width at 1440 they drew 1,206px around text that the measure stops at about 480px.
  for (const selector of ['.prl-assumptions', '.prl-formula', '.prl-uncertainty']) {
    it(`caps ${selector} at the measure plus its padding, as \`.prl-callout\` is`, () => {
      const box = cascaded(everySize, selector);
      assert.equal(box.get('padding'), 'var(--prl-space-6)');
      assert.equal(box.get('max-width'), cascaded(everySize, '.prl-callout').get('max-width'));
    });
  }
});

describe('the Coach jump bar', () => {
  it('inks its links as links at rest', () => {
    const link = cascaded(everySize, '.prl-coach__jump-link');
    assert.equal(link.get('color'), 'var(--prl-accent-text)');
    assert.equal(link.get('text-decoration-line'), 'underline');
    assert.equal(link.get('text-decoration-color'), 'var(--prl-accent-edge)');
  });

  it('spaces the links apart within what the 22rem rail holds on one line', () => {
    assert.equal(
      cascaded(everySize, '.prl-coach__jump-list').get('gap'),
      'var(--prl-space-1) var(--prl-space-4)',
    );
  });
});

describe('the uncertainty method chip', () => {
  it('sets the monospace face on both method chips from a rule of their own', () => {
    for (const method of ['.prl-coach__method', '.prl-uncertainty__method']) {
      assert.equal(cascaded(everySize, method).get('font-family'), 'var(--prl-font-mono)', method);
    }
  });

  it("comes out as the Coach's method chip, and keeps the chip's own box", () => {
    const chip = cascaded(everySize, '.prl-chip');
    const coach = cascaded(everySize, '.prl-chip', '.prl-coach__method');
    const note = cascaded(everySize, '.prl-chip', '.prl-uncertainty__method');
    assert.deepEqual(note, coach);
    for (const [property, value] of note) {
      if (property === 'font-family' || property === 'letter-spacing') continue;
      assert.equal(value, chip.get(property), `the method chip changes the chip's ${property}`);
    }
  });
});

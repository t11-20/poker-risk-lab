/**
 * Shared components that rendered differently by where they sat: a panel title's face followed its tag,
 * the select's platform arrow sat in the capsule's curve, an empty box ran the page's width, the Coach's
 * jump links read as captions, and the uncertainty chip dropped the chip's own layout.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { declarationsOf, evaluateCss, withMedia } from './support/css-math.ts';

const css = readFileSync(new URL('../src/styles/components.css', import.meta.url), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);

/** The body of every `@media` block whose prelude is exactly `prelude`, joined. */
function mediaBody(sheet: string, prelude: string): string {
  const bodies: string[] = [];
  for (let head = sheet.indexOf(`@media ${prelude} {`); head >= 0; ) {
    const start = sheet.indexOf('{', head) + 1;
    let depth = 1;
    let end = start;
    for (; end < sheet.length && depth > 0; end += 1) {
      if (sheet[end] === '{') depth += 1;
      if (sheet[end] === '}') depth -= 1;
    }
    bodies.push(sheet.slice(start, end - 1));
    head = sheet.indexOf(`@media ${prelude} {`, end);
  }
  assert.ok(bodies.length > 0, `no @media ${prelude} block`);
  return bodies.join('\n');
}

function withoutMedia(sheet: string): string {
  let out = sheet;
  for (let head = out.indexOf('@media'); head >= 0; head = out.indexOf('@media')) {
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

/** Later declarations win, as they do for selectors of equal specificity. */
function cascaded(sheet: string, selector: string): Map<string, string> {
  const declarations = new Map<string, string>();
  let matched = 0;
  for (const [, list = '', body = ''] of sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!list.split(',').some((part) => part.trim() === selector)) continue;
    matched += 1;
    for (const declaration of body.split(';')) {
      const [property = '', ...value] = declaration.split(':');
      if (value.length > 0) declarations.set(property.trim(), value.join(':').trim());
    }
  }
  assert.ok(matched > 0, `no rule for ${selector}`);
  return declarations;
}

const everySize = withoutMedia(css);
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
      'linear-gradient(45deg, transparent 50%, currentColor 50%),\n' +
        '    linear-gradient(135deg, currentColor 50%, transparent 50%)',
    );
    assert.equal(select.get('background-repeat'), 'no-repeat');
  });

  it('sets the caret at the end, two tiles meeting in a point, clear of the text and the curve', () => {
    const size = select.get('background-size') ?? '';
    const tile = /^(var\(--prl-space-\d+\)) \1$/u.exec(size)?.[1];
    assert.ok(tile !== undefined, `the caret tiles are not square: ${size}`);
    const position = (select.get('background-position') ?? '').replace(/\s+/gu, ' ');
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
    const forced = cascaded(mediaBody(css, '(forced-colors: active)'), '.prl-select');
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
  it("keeps the chip's own display, padding and border, as the Coach's method chip does", () => {
    const method = cascaded(everySize, '.prl-uncertainty__method');
    for (const property of ['display', 'padding-inline', 'border']) {
      assert.equal(method.get(property), undefined, `.prl-uncertainty__method overrides ${property}`);
    }
  });
});

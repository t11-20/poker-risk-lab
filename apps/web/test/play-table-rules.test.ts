/**
 * The play screen's action row and Coach rail, held as the rules that fixed them. Each figure is what
 * Chrome measured on `/play?state=decision`.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const STYLES = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'styles');
const css = readFileSync(join(STYLES, 'play.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');

/** The bodies of every block opened by `opener`, joined, braces balanced. */
function block(sheet: string, opener: string): string {
  const bodies: string[] = [];
  for (let at = sheet.indexOf(`${opener} {`); at >= 0; at = sheet.indexOf(`${opener} {`, at + 1)) {
    const open = sheet.indexOf('{', at);
    let depth = 0;
    for (let i = open; i < sheet.length; i += 1) {
      if (sheet[i] === '{') depth += 1;
      else if (sheet[i] === '}' && --depth === 0) {
        bodies.push(sheet.slice(open + 1, i));
        break;
      }
    }
  }
  assert.ok(bodies.length > 0, `no "${opener}" block`);
  return bodies.join('\n');
}

/** What the plain rules of `sheet` set `property` to for `selector`, the last one winning. */
function value(sheet: string, selector: string, property: string): string | undefined {
  let found: string | undefined;
  for (const [, list = '', body = ''] of sheet.matchAll(/([^{}@]+)\{([^{}]*)\}/gu)) {
    if (!list.split(',').some((part) => part.trim() === selector)) continue;
    const hit = new RegExp(`(?:^|;)\\s*${property}:\\s*([^;]+);`, 'u').exec(body)?.[1];
    if (hit !== undefined) found = hit.trim().replace(/\s+/gu, ' ');
  }
  return found;
}

const NARROW_COLUMN = '@container prl-play-column (width < 46rem)';

describe('the sticky action row on a phone (play-08)', () => {
  it('sizes each button on its label, so Fold, Call and Raise share one row when the words fit', () => {
    // The 8rem basis wrapped Raise onto a second row: a 169px sticky row at 390.
    assert.equal(value(block(css, NARROW_COLUMN), '.prl-play .prl-action-btn', 'flex'), '1 1 max-content');
  });

  it('never lets a button shrink below its words, which split "Raise" at 360 with 200% text', () => {
    assert.equal(value(block(css, NARROW_COLUMN), '.prl-play .prl-action-btn', 'min-width'), undefined);
  });

  it('keeps the primary the widest of the three, so it is not told by its fill alone', () => {
    assert.equal(value(css, '.prl-play .prl-action-btn--primary', 'flex-grow'), '1.6');
  });
});

describe('the Coach rail from 900px (play-09)', () => {
  const RAIL = '@media (min-width: 56.25em)';

  it('frames the scroller itself, so a clipped rail still has a bottom edge', () => {
    // The border was on the card inside the scroller, so at 1440x900 the rail ended mid-sentence.
    const rail = block(css, RAIL);
    assert.equal(value(rail, '.prl-play__coach', 'border'), '1px solid var(--prl-line)');
    assert.equal(value(rail, '.prl-play__coach', 'overflow-y'), 'auto');
    assert.equal(value(rail, '.prl-play__coach', 'scrollbar-gutter'), 'stable');
    assert.equal(value(rail, '.prl-play__coach > .prl-coach', 'border'), '0');
  });

  it('paints the rail after the 600px rule that clears the sheet, so its fill is not transparent', () => {
    const fill = css.lastIndexOf('background-color: var(--prl-surface-panel);\n    scrollbar-gutter');
    const cleared = css.indexOf('background-color: transparent', css.indexOf('@media (min-width: 37.5em)'));
    assert.ok(fill > cleared && cleared > 0, 'the rail fill must come after the transparent sheet rule');
  });
});

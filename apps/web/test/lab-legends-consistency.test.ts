/**
 * Lab and Legends draw sibling parts alike: one page head (padding, strong rule, section links inside it),
 * and a saved spot boxed like a Lab card. Each drifted after round 1 fixed only one of the pair.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const read = (...parts: string[]): string => readFileSync(join(SRC, ...parts), 'utf8');
const uncomment = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//gu, '');

function declarations(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const match = new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`, 'u').exec(uncomment(css));
  assert.ok(match !== null, `no rule for ${selector}`);
  return match[1] ?? '';
}

describe('one page head across Lab and Legends', () => {
  const lab = read('styles', 'lab.css');
  const page = read('styles', 'page.css');
  const legends = read('styles', 'legends.css');

  it('Lab keeps the shared head padding rather than its own (REGRESSION)', () => {
    assert.doesNotMatch(uncomment(lab), /\.prl-lab-page \.prl-page-head \{/u);
  });

  it('the page head and the Legends head close on the same strong rule (REGRESSION)', () => {
    const border = /border-block-end: ([^;]+);/u;
    assert.equal(border.exec(declarations(page, '.prl-page-head'))?.[1], 'var(--prl-hairline-strong)');
    assert.equal(border.exec(declarations(legends, '.prl-legend-head'))?.[1], 'var(--prl-hairline-strong)');
  });

  it('the eyebrow sits 12px over the title in both heads (REGRESSION)', () => {
    // The page head's 8px gap plus the eyebrow's margin; Legends' head spaces its children 12px.
    assert.match(declarations(page, '.prl-page-head'), /gap: var\(--prl-space-4\);/u);
    assert.match(
      declarations(page, '.prl-page-head > .prl-eyebrow'),
      /margin-block-end: var\(--prl-space-2\);/u,
    );
    assert.match(declarations(legends, '.prl-legend-head'), /gap: var\(--prl-space-5\);/u);
  });

  it("/lab's section links sit inside its head, as Legends' do (REGRESSION)", () => {
    const source = read('app', 'lab', 'page.tsx');
    const open = source.indexOf('<header className="prl-page-head">');
    const close = source.indexOf('</header>', open);
    const links = source.indexOf('className="prl-lab-shortcuts"');
    assert.ok(open >= 0 && close > open, 'the /lab head has moved; this needs updating');
    assert.ok(links > open && links < close, 'the shortcuts are outside the page head');
  });
});

describe('a saved spot is drawn as a Lab card', () => {
  const lab = read('styles', 'lab.css');
  const spots = read('styles', 'spot-editor.css');
  const pick = (css: string, selector: string, property: string): string | undefined =>
    new RegExp(`${property}: ([^;]+);`, 'u').exec(declarations(css, selector))?.[1];

  // The Lab card's own bottom padding is 0 because its footer bleeds; its top and sides are the value.
  it('with the Lab card padding and radius (REGRESSION)', () => {
    const labPadding = pick(lab, '.prl-lab-card', 'padding')?.split(' ')[0];
    assert.equal(pick(spots, '.prl-spot-list__item', 'padding'), labPadding);
    assert.equal(
      pick(spots, '.prl-spot-list__item', 'border-radius'),
      pick(lab, '.prl-lab-card', 'border-radius'),
    );
  });

  it('with an ink title that keeps its underline (REGRESSION)', () => {
    const link = declarations(spots, '.prl-spot-list__title a');
    assert.match(link, /color: var\(--prl-text\);/u);
    assert.doesNotMatch(link, /text-decoration/u);
  });
});

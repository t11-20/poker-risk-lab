/**
 * Lab and Legends draw one page head: the same top padding, the same strong rule, and the section links
 * inside the head above that rule. Lab's title sat 20px higher, under a paler rule, with its links below it.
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

  it("/lab's section links sit inside its head, as Legends' do (REGRESSION)", () => {
    const source = read('app', 'lab', 'page.tsx');
    const open = source.indexOf('<header className="prl-page-head">');
    const close = source.indexOf('</header>', open);
    const links = source.indexOf('className="prl-lab-shortcuts"');
    assert.ok(open >= 0 && close > open, 'the /lab head has moved; this needs updating');
    assert.ok(links > open && links < close, 'the shortcuts are outside the page head');
  });
});

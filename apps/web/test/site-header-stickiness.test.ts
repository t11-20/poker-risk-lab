import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { ruleValue } from '../../../packages/ui/test/support/css-math.ts';

const readSheet = (path: string) =>
  readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');

it('declares the header inset once so release is independent of stylesheet order', () => {
  const selector = '.prl-shell__header';
  const property = 'inset-block-start';
  assert.equal(ruleValue(readSheet('../src/styles/nav.css'), selector, property), 'var(--prl-header-inset)');
  assert.equal(ruleValue(readSheet('../src/app/globals.css'), selector, property), undefined);
});

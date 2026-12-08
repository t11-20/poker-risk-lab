/**
 * The CSS helpers read a container or feature query as a condition, as they do a media query. Read as
 * unconditional, a rule inside `@container` passed for one at every width.
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  atRuleBodies,
  conditionalBlocks,
  conditionPaths,
  conditionsOf,
  declarationsOf,
  ruleValue,
  withMedia,
  withoutAtRules,
} from './support/css-math.ts';

const SHEET = `
.a { font-size: 1rem; }
@container card (width >= 40rem) { .a { font-size: 2rem; } }
@supports (display: grid) { .a { color: red; } @media (width < 20em) { .a { color: blue; } } }
@media (width < 20em) { .a { font-size: 3rem; } }
@keyframes spin { from { opacity: 0; } }
`;

describe('css-math conditions', () => {
  it('leaves a container and a feature query out unless it is named', () => {
    assert.deepEqual([...declarationsOf(withMedia(SHEET), '.a')], [['font-size', '1rem']]);
    assert.equal(
      declarationsOf(withMedia(SHEET, '@container card (width >= 40rem)'), '.a').get('font-size'),
      '2rem',
    );
  });

  it('applies a nested query only when its parent holds too', () => {
    assert.equal(declarationsOf(withMedia(SHEET, '(width < 20em)'), '.a').get('color'), undefined);
    const both = declarationsOf(withMedia(SHEET, '@supports (display: grid)', '(width < 20em)'), '.a');
    assert.equal(both.get('color'), 'blue');
  });

  it('lists every condition, nested ones included, and no at-rule that holds no style rule', () => {
    assert.deepEqual(conditionsOf(SHEET), [
      '@container card (width >= 40rem)',
      '@supports (display: grid)',
      '(width < 20em)',
    ]);
  });

  it('gives a nested condition with the one enclosing it', () => {
    assert.deepEqual(conditionPaths(SHEET), [
      ['@container card (width >= 40rem)'],
      ['@supports (display: grid)'],
      ['@supports (display: grid)', '(width < 20em)'],
      ['(width < 20em)'],
    ]);
  });

  it('refuses an at-rule that would change the cascade', () => {
    assert.throws(() => conditionalBlocks('@layer base { .a { color: red; } }'), /cannot read @layer/u);
  });

  it('refuses it through every helper, so no rule test reads past it', () => {
    const layered = `${SHEET} @scope (.card) { .a { color: red; } }`;
    assert.throws(() => withoutAtRules(layered), /cannot read @scope/u);
    assert.throws(() => ruleValue(layered, '.a', 'color'), /cannot read @scope/u);
    assert.throws(() => atRuleBodies(layered, '@media (width < 20em)'), /cannot read @scope/u);
  });

  it('finds a block by its head at any depth, and the rules outside every block', () => {
    assert.equal(
      atRuleBodies(SHEET, '@media (width < 20em)'),
      ' .a { color: blue; } \n .a { font-size: 3rem; } ',
    );
    assert.equal(ruleValue(SHEET, '.a', 'font-size'), '1rem');
    assert.equal(ruleValue(SHEET, '.a', 'color'), undefined);
  });

  it('reads every stylesheet in the app and the package without refusing one', () => {
    const roots = ['../src/styles/', '../../../apps/web/src/styles/'];
    const sheets = roots.flatMap((root) =>
      readdirSync(new URL(root, import.meta.url))
        .filter((name) => name.endsWith('.css'))
        .map((name) => readFileSync(new URL(root + name, import.meta.url), 'utf8')),
    );
    assert.ok(sheets.length > 10, `read ${sheets.length} stylesheets`);
    const conditions = sheets.flatMap((sheet) => conditionsOf(sheet.replace(/\/\*[\s\S]*?\*\//gu, '')));
    assert.ok(conditions.some((condition) => condition.startsWith('@container')));
    assert.ok(conditions.some((condition) => condition.startsWith('@supports')));
  });
});

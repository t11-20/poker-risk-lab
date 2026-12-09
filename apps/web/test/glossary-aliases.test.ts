// A merged glossary entry keeps its old id as an anchor, so a `/learn/glossary#domination` link made
// before the merge lands on "Dominated hand" rather than at the top of the page.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { glossary } from '@prl/content';
import { ruleValue } from '../../../packages/ui/test/support/css-math.ts';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const BROWSER = readFileSync(join(SRC, 'components', 'GlossaryBrowser.tsx'), 'utf8');
const CSS = readFileSync(join(SRC, 'styles', 'learn.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');

describe('a merged glossary id', () => {
  it('ships, so this cannot pass by finding nothing', () => {
    const aliases = glossary().flatMap((entry) => entry.aliases ?? []);
    assert.ok(aliases.includes('domination'), `the shipped aliases are: ${aliases.join(', ')}`);
  });

  it('is rendered as an anchor inside the entry it was merged into', () => {
    const article =
      /<article className="prl-learn-glossary__entry" id=\{entry\.id\}[\s\S]*?<\/article>/u.exec(BROWSER);
    assert.ok(article !== null, 'the entry is no longer an <article> carrying its id');
    assert.match(
      article[0],
      /\(entry\.aliases \?\? \[\]\)\.map\(\(alias\) => \(\s*<span className="prl-learn-glossary__alias" id=\{alias\}/u,
      'an alias no longer renders an element with its id',
    );
  });

  it('takes no room in the card, clears the sticky header, and lights the card as a target', () => {
    const rule = /\.prl-learn-glossary__alias \{([^}]*)\}/u.exec(CSS)?.[1] ?? '';
    assert.match(rule, /position: absolute;/u, 'an in-flow anchor adds a grid row and a gap to the card');
    const card = '.prl-learn-glossary__entry';
    const padding = ruleValue(CSS, card, 'padding');
    const borderWidth = ruleValue(CSS, card, 'border')?.split(' ')[0];
    assert.ok(padding && borderWidth, 'the entry needs a measured padding and border');
    assert.equal(
      ruleValue(CSS, '.prl-learn-glossary__alias:target', 'scroll-margin-block-start'),
      `calc(${padding} + ${borderWidth})`,
      'an alias starts at the content edge, so its scroll margin must include both insets',
    );
    assert.match(CSS, /\.prl-learn-glossary__entry:has\(> \.prl-learn-glossary__alias:target\)/u);
  });
});

// A merged glossary entry keeps its old id as an anchor, so a `/learn/glossary#domination` link made
// before the merge lands on "Dominated hand" rather than at the top of the page.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { glossary } from '@prl/content';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const BROWSER = readFileSync(join(SRC, 'components', 'GlossaryBrowser.tsx'), 'utf8');
const CSS = readFileSync(join(SRC, 'styles', 'learn.css'), 'utf8');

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
    assert.match(
      CSS,
      /\.prl-learn-glossary__alias:target \{\s*scroll-margin-block-start: var\(--prl-space-0\);/u,
    );
    assert.match(CSS, /\.prl-learn-glossary__entry:has\(> \.prl-learn-glossary__alias:target\)/u);
  });
});

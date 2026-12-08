/**
 * Profile names that hold a hyphenated compound broke inside it at 1440 ("Foundational Read- / Based
 * Player"), which reads as a typo. Each compound is kept on one line, from 360px (22.5em) up only.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement, type ReactElement } from 'react';
import { nameWords } from '../src/lib/name-words.ts';
import { importPage, markup } from './page-render.ts';

const { ArchetypeName } = await importPage<{ ArchetypeName(props: { name: string }): ReactElement }>(
  '../src/components/ArchetypeName.tsx',
);

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const read = (...path: string[]): string => readFileSync(join(SRC, ...path), 'utf8');
const css = read('styles', 'legends.css').replace(/\/\*[\s\S]*?\*\//gu, '');

describe('hyphenated profile names', () => {
  it('marks every word that holds a hyphen, and keeps the words in order', () => {
    assert.deepEqual(nameWords('Foundational Read-Based Player'), [
      { text: 'Foundational', compound: false },
      { text: 'Read-Based', compound: true },
      { text: 'Player', compound: false },
    ]);
    assert.deepEqual(
      nameWords('Fundamentals-First Study Model').map((word) => word.compound),
      [true, false, false],
    );
    assert.deepEqual(nameWords('Calling Station'), [
      { text: 'Calling', compound: false },
      { text: 'Station', compound: false },
    ]);
    for (const name of ['Disciplined Mixed-Format Specialist', 'Heads-Up Pressure Expert', 'Plain']) {
      assert.equal(
        nameWords(name)
          .map((word) => word.text)
          .join(' '),
        name,
      );
    }
  });

  it('keeps a compound on one line from 22.5em, not below, where it is wider than a card (REGRESSION)', () => {
    const nowrap =
      /@media \(min-width: 22\.5em\) \{\s*\.prl-legend-compound \{\s*white-space: nowrap;\s*\}\s*\}/u;
    assert.match(css, nowrap);
    assert.equal([...css.matchAll(/\.prl-legend-compound \{/gu)].length, 1, 'a second compound rule');
    assert.match(
      /\n\.prl-legend-identity__archetype \{([^}]*)\}/u.exec(css)?.[1] ?? '',
      /text-wrap: balance;/u,
    );
  });

  it('renders card and compare names through ArchetypeName, one element so a flex link keeps its spaces', () => {
    for (const name of ['Foundational Read-Based Player', 'Heads-Up Pressure Expert', 'Calling Station']) {
      const html = markup(createElement(ArchetypeName, { name }));
      assert.equal(html.replace(/<[^>]*>/gu, ''), name, 'the words lost a space between them');
      assert.equal(/^<span>[\s\S]*<\/span>$/u.test(html), true, 'not one element');
      for (const word of nameWords(name).filter((one) => one.compound)) {
        assert.match(html, new RegExp(`<span class="prl-legend-compound">${word.text}</span>`, 'u'));
      }
    }
    assert.match(
      read('components', 'LegendCard.tsx'),
      /<Heading className="prl-legend-identity__archetype">\s*<ArchetypeName name=\{disclosure\.archetypeName\} \/>/u,
    );
    assert.match(
      read('app', 'legends', 'compare', 'page.tsx'),
      /<Link href=\{profileHref\(entry\.profileId, difficulty\)\}>\s*<ArchetypeName name=\{entry\.disclosure\.archetypeName\} \/>/u,
    );
    // At display size an unbroken "Fundamentals-First" made the profile page 366px wide at 360.
    assert.match(
      read('app', 'legends', '[profileId]', 'page.tsx'),
      /<h1 className="prl-legend-head__title prl-display-2">\{disclosure\.archetypeName\}<\/h1>/u,
    );
  });
});

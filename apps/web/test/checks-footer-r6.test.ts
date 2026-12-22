/**
 * `/checks` stated the lookup claim three times, and the footer repeated the header's five sections.
 * These hold the fold and the footer's structure.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { ReactElement } from 'react';
import { declarationsOf, withMedia } from '../../../packages/ui/test/support/css-math.ts';
import { PROOF } from '../src/lib/checks.ts';
import { importPage, markup } from './page-render.ts';

const { SiteFooter } = await importPage<{ SiteFooter(): ReactElement }>('../src/components/SiteFooter.tsx');

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const code = (path: string): string => read(path).replace(/\{\/\*[\s\S]*?\*\/\}|\/\*[\s\S]*?\*\//gu, '');
const css = (path: string, ...media: string[]): string =>
  withMedia(read(path).replace(/\/\*[\s\S]*?\*\//gu, ''), ...media);

describe('/checks', () => {
  const page = code('../src/app/checks/page.tsx');
  const odds = PROOF.find((entry) => entry.claim === 'Nothing is looked up in an odds table');

  it('states the lookup claim once, in its row, with no section repeating it', () => {
    assert.doesNotMatch(page, /<section|<h2|prl-checks__source|prl-checks__prose/u);
    assert.match(page, /\{PROOF\.map\(/u);
    assert.doesNotMatch(read('../src/styles/checks.css'), /prl-checks__(?:source|prose)/u);
  });

  it('keeps every fact the folded section carried in that row', () => {
    assert.ok(odds !== undefined, 'the odds-table row is gone; point this test at it');
    for (const fact of [
      'computed from the actual deck',
      'every deal counted exactly, or random deals with a margin of error',
      'the assumptions it was computed under',
      'bundled copy',
      'can be stale',
      'says so at the top',
    ]) {
      assert.ok(odds.detail.includes(fact), `the row lost "${fact}"`);
    }
  });
});

describe('"Your record" on the 404', () => {
  it('starts at the list’s edge, with no empty suit slot before it', () => {
    const source = code('../src/app/not-found.tsx');
    assert.match(source, /RECORD_DESTINATION\.label/u);
    assert.doesNotMatch(source, /<SuitMark area=\{null\}/u);
  });
});

describe('the footer’s links', () => {
  const footer = markup(SiteFooter());
  const [scripted = '', unscripted = ''] = [
    footer.replace(/<noscript>[\s\S]*?<\/noscript>/gu, ''),
    /<noscript>([\s\S]*?)<\/noscript>/u.exec(footer)?.[1],
  ];
  const labels = (html: string): string[] =>
    [...html.matchAll(/prl-footer__link-label">([^<]*)</gu)].map(([, label = '']) => label);

  it('are the documents and the record, in one wrapping row', () => {
    assert.deepEqual(labels(scripted), [
      'Terms of use',
      'What is stored about you',
      'Responsible use',
      'Your record',
    ]);
    const list = declarationsOf(css('../src/app/globals.css'), '.prl-footer__list');
    assert.equal(list.get('display'), 'flex');
    assert.equal(list.get('flex-wrap'), 'wrap');
  });

  it('add the five sections only without scripts, where a phone cannot open the menu', () => {
    assert.deepEqual(labels(unscripted), ['Learn', 'Play', 'Lab', 'Legends', 'Review']);
  });
});

describe('"This sitting"', () => {
  const sitting = code('../src/components/SessionDuration.tsx');
  const globals = '../src/app/globals.css';

  it('is a footer row with the footer’s rule above it', () => {
    assert.match(sitting, /<div className="prl-footer__statement prl-footer__sitting">/u);
    const row = declarationsOf(css(globals), '.prl-footer__sitting');
    assert.equal(row.get('border-block-start'), 'var(--prl-hairline)');
    assert.equal(row.get('padding-block-start'), 'var(--prl-space-8)');
  });

  it('keeps the name /responsible-use gives it, then the time, the reminder and Hide', () => {
    assert.match(
      read('../src/app/responsible-use/page.tsx'),
      /a block called <strong>This sitting<\/strong>/u,
    );
    const row = /prl-footer__sitting-row">([\s\S]*?)role="status"/u.exec(sitting)?.[1] ?? '';
    const parts = [
      '>This sitting<',
      '{`Open for $',
      'Remind me after',
      'Hide this',
    ];
    const places = parts.map((part) => row.indexOf(part));
    assert.ok(
      places.every((place, index) => place >= 0 && place > (places[index - 1] ?? -1)),
      `${places.join(', ')}`,
    );
  });

  it('stacks on a phone and is one wrapping row from 600px', () => {
    const row = '.prl-footer__sitting-row';
    assert.equal(declarationsOf(css(globals), row).get('display'), 'grid');
    const tablet = declarationsOf(css(globals, '(min-width: 37.5em)'), row);
    assert.equal(tablet.get('display'), 'flex');
    assert.equal(tablet.get('flex-wrap'), 'wrap');
  });

  it('keeps the reminder in a region that is mounted before it has anything to say', () => {
    assert.match(sitting, /<p className="prl-footer__prose" role="status">\s*\{reminderDue\s*\?/u);
  });
});

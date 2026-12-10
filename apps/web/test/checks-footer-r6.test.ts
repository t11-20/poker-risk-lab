/**
 * Round-6 Learn `missed` items. `/checks` said "nothing is looked up" three times (the odds-table row,
 * a section under it that dropped the rows' two columns, and the footer); the section is folded into
 * the row. "Your record" kept an empty suit slot and sat 24px in from the five sections, reading as a
 * child of Review. "This sitting" hung under the footer's grid with no rule above it.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { declarationsOf, withMedia } from '../../../packages/ui/test/support/css-math.ts';
import { PROOF } from '../src/lib/checks.ts';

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
      'exact enumeration, or Monte Carlo with an interval',
      'the assumptions it was computed under',
      'bundled copy',
      'can be stale',
      'says so at the top',
    ]) {
      assert.ok(odds.detail.includes(fact), `the row lost "${fact}"`);
    }
  });
});

describe('"Your record" among the sections', () => {
  for (const [where, path] of [
    ['footer', '../src/components/SiteFooter.tsx'],
    ['404', '../src/app/not-found.tsx'],
  ] as const) {
    it(`starts at the ${where} list's edge, with no empty suit slot before it`, () => {
      const source = code(path);
      assert.match(source, /RECORD_DESTINATION\.label/u);
      assert.doesNotMatch(source, /<SuitMark area=\{null\}/u);
    });
  }
});

describe('"This sitting"', () => {
  const sitting = code('../src/components/SessionDuration.tsx');
  const globals = '../src/app/globals.css';
  const part = '.prl-footer__sitting';

  it('is a footer row with the footer’s rule above it', () => {
    assert.match(sitting, /<div className="prl-footer__statement prl-footer__sitting">/u);
    const row = declarationsOf(css(globals), part);
    assert.equal(row.get('border-block-start'), 'var(--prl-hairline)');
    assert.equal(row.get('padding-block-start'), 'var(--prl-space-8)');
  });

  it('lays its parts on the footer’s own columns from 600px, the note beside the controls', () => {
    const tablet = css(globals, '(min-width: 37.5em)');
    assert.equal(declarationsOf(tablet, part).get('grid-template-columns'), 'subgrid');
    assert.equal(declarationsOf(tablet, `${part} > .prl-note`).get('grid-column'), '2');
    const wide = css(globals, '(min-width: 37.5em)', '(min-width: 62.5em)');
    assert.equal(declarationsOf(wide, `${part} > .prl-footer__heading`).get('grid-column'), '1');
    assert.equal(
      declarationsOf(wide, `${part} > :not(.prl-footer__heading):not(.prl-note)`).get('grid-column'),
      '2',
    );
    assert.equal(declarationsOf(wide, `${part} > .prl-note`).get('grid-column'), '3');
  });
});

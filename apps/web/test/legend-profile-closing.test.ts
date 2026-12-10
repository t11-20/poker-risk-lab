/**
 * The profile page's closing buttons matched only the home hero at 56px, one section intro was set
 * in caption type, and the empty "what you have seen" section was a nine-line implementation note
 * every visitor read. The facts that note carried stay, behind a disclosure.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const PAGE = readFileSync(new URL('../src/app/legends/[profileId]/page.tsx', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../src/styles/legends.css', import.meta.url), 'utf8');

const seenBranch = (): string => {
  const start = PAGE.indexOf("learn.data.observedBasis?.kind !== 'your-play' ? (");
  const end = PAGE.indexOf('<ObservedTable', start);
  assert.ok(start > 0 && end > start, 'the empty branch was not found');
  return PAGE.slice(start, end);
};

describe('the profile page', () => {
  it('sizes every Legends button like the masthead one, never the home hero size', () => {
    assert.doesNotMatch(PAGE, /prl-btn--lg/u);
    assert.ok((PAGE.match(/prl-btn--md/gu) ?? []).length >= 3, 'three medium buttons');
  });

  it('sets the measured table intro as body prose, like the sections either side', () => {
    assert.match(PAGE, /<p className="prl-prose">\s*\{`\$\{note\} Every/u);
    assert.doesNotMatch(PAGE + CSS, /prl-legend-observed__note/u);
  });

  it('says why the seen section is empty in one short box, with the reasons behind a disclosure', () => {
    const branch = seenBranch();
    assert.match(branch, /<div className="prl-empty prl-legend-seen">/u);
    const visible =
      /<div className="prl-empty prl-legend-seen">\s*<p>([\s\S]*?)<\/p>/u.exec(branch)?.[1] ?? '';
    const words = visible.replace(/\s+/gu, ' ').trim();
    assert.ok(words.length > 0 && words.length <= 200, `visible text is ${words.length} characters`);
    assert.match(words, /reference opponent/u);
    assert.match(branch, /<details className="prl-disclose">/u);
    assert.match(branch, /<summary className="prl-disclose__summary">Why this is empty<\/summary>/u);
    // The same three missing things as before, still counted from the table's own rows.
    assert.match(branch, /which of the twelve styles/u);
    assert.match(branch, /\{FREQUENCY_COUNT_WORD\}/u);
    assert.match(branch, /whether raising was\s+legal/u);
  });

  it('stretches the disclosure across the empty box, which otherwise starts its items', () => {
    assert.match(CSS, /\.prl-legend-seen > \.prl-disclose \{\s*justify-self: stretch;/u);
  });
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { breakEnds } from '../src/lib/break-ends.ts';

function pieces(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (const end of breakEnds(text)) {
    out.push(text.slice(start, end));
    start = end;
  }
  out.push(text.slice(start));
  return out;
}

describe('breakEnds', () => {
  it('offers a break after a mark between two letters or digits', () => {
    assert.deepEqual(pieces('prl.tour.dismissed'), ['prl.', 'tour.', 'dismissed']);
    assert.deepEqual(pieces('docs/production/legal-review-requirements.md'), [
      'docs/',
      'production/',
      'legal-',
      'review-',
      'requirements.',
      'md',
    ]);
    assert.deepEqual(pieces('localhost:3001'), ['localhost:', '3001']);
  });

  it('keeps a run of marks whole, so a flag or a scheme is not split (NEGATIVE CONTROL)', () => {
    assert.deepEqual(pieces('--filter'), ['--filter']);
    assert.deepEqual(pieces('http://127.0.0.1'), ['http://127.', '0.', '0.', '1']);
    assert.deepEqual(pieces('@prl/content'), ['@prl/', 'content']);
  });
});

describe('BreakableText', () => {
  it('breaks below 22.5em, or below 24em with breakOnPhone, through the shared media-query hook', () => {
    const source = readFileSync(new URL('../src/components/BreakableText.tsx', import.meta.url), 'utf8');
    assert.match(source, /import \{ useMediaQuery \} from '@prl\/ui';/u);
    assert.match(source, /const COMPACT_QUERY = '\(width < 22\.5em\)';/u);
    assert.match(source, /const PHONE_QUERY = '\(width < 24em\)';/u);
    assert.match(source, /useMediaQuery\(breakOnPhone \? PHONE_QUERY : COMPACT_QUERY\)/u);
    assert.doesNotMatch(source, /matchMedia|useSyncExternalStore/u);
  });
});

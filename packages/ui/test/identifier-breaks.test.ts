/**
 * Only the narrow layout may break a long camelCase name, and only before an internal capital. A break
 * after a minus made "-16 chips" read as 16, and a break opportunity at the default size moved lines.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { identifierParts, type WrappingWord, wrappingWords } from '../src/identifier-breaks.ts';
import { createMediaQueryStore, type MediaQueryState } from '../src/media-query.ts';
import { NARROW_TEXT_QUERY } from '../src/narrow-text.ts';
import { loadComponent } from './support/render-component.ts';

const WHOLE = [
  '-16',
  '=-16',
  'exp(-0.7407)',
  'exp(-2µB/σ²).',
  '-1895',
  '22-99',
  'A2s-A9s',
  'A-2-3-4-5',
  'iPhone',
  'McDonald',
  'JavaScript',
  // 15 letters and a capital start: the length passes, the lowercase start keeps it whole.
  'ObservedWinRate',
  '100BB',
  '3Bet',
  'AKs',
  'QJo',
  'EV',
  'e.g.',
  'toCall',
  'equity-when-called',
  'rule-of-2-and-4',
  'Malmuth–Harville,',
  'fl_overcards',
  'player.name',
  'dimensionless',
  'Substituting',
  '0.7407',
  'IDs',
  'Ah',
  // 11 letters, one under the floor.
  'abcdefghiJk',
] as const;

const SENTENCE = 'see observedWinRateInterval and downswingOutlook. Hands AA-TT, at -16 chips.';

test('a long camelCase name breaks before each internal capital, punctuation kept on its piece', () => {
  assert.deepEqual(identifierParts('observedWinRateInterval'), ['observed', 'Win', 'Rate', 'Interval']);
  assert.deepEqual(identifierParts('downswingOutlook.'), ['downswing', 'Outlook.']);
  assert.deepEqual(identifierParts('(equityWhenCalled),'), ['(equity', 'When', 'Called),']);
  // 12 letters is the floor.
  assert.deepEqual(identifierParts('abcdefghijkL'), ['abcdefghijk', 'L']);
});

test('a minus, a hyphen, a range, a proper noun and a short name stay one piece', () => {
  assert.ok(WHOLE.length >= 25, `only ${String(WHOLE.length)} whole-word cases were listed`);
  for (const word of WHOLE) assert.deepEqual(identifierParts(word), [word], word);
});

test('the narrow layout handles a camelCase word and a hand range, and nothing else', () => {
  const expected: WrappingWord[] = [
    { start: 4, text: 'observedWinRateInterval', parts: ['observed', 'Win', 'Rate', 'Interval'] },
    { start: 32, text: 'downswingOutlook.', parts: ['downswing', 'Outlook.'] },
    { start: 56, text: 'AA-TT,' },
  ];
  assert.deepEqual(wrappingWords(SENTENCE), expected);
  for (const { start, text } of expected) assert.equal(SENTENCE.slice(start, start + text.length), text);
  assert.deepEqual(
    wrappingWords(`${WHOLE.filter((word) => !/^[2A]/u.test(word)).join(' ')} at -16 chips`),
    [],
  );
});

test('the server render is the plain string, so the default size has no break and no span', async () => {
  const CardText = await loadComponent<{ readonly text: string }>('components/CardText', 'CardText');
  const markup = renderToStaticMarkup(createElement(CardText, { text: SENTENCE }));
  assert.equal(markup, SENTENCE);
});

test('the narrow render puts a <wbr> before each capital and spans the whole word', async () => {
  const NarrowWords = await loadComponent<{
    readonly text: string;
    readonly words: readonly WrappingWord[];
  }>('components/NarrowText', 'NarrowWords');
  const markup = renderToStaticMarkup(
    createElement(NarrowWords, { text: SENTENCE, words: wrappingWords(SENTENCE) }),
  );
  assert.equal(
    markup,
    'see <span class="prl-text-identifier">observed<wbr/>Win<wbr/>Rate<wbr/>Interval</span> and ' +
      '<span class="prl-text-identifier">downswing<wbr/>Outlook.</span> Hands ' +
      '<span class="prl-text-keep">AA-TT,</span> at -16 chips.',
  );
  assert.equal(markup.replace(/<[^>]*>/gu, ''), SENTENCE);
});

/** A query whose `matches` the test can change, and whose listener the store must drop. */
function fakeQuery(initial: boolean): {
  readonly host: { matchMedia(query: string): MediaQueryState };
  readonly queries: string[];
  setMatches(next: boolean): void;
  listenerCount(): number;
} {
  let matches = initial;
  const listeners = new Set<() => void>();
  const queries: string[] = [];
  return {
    queries,
    host: {
      matchMedia(query: string): MediaQueryState {
        queries.push(query);
        return {
          get matches() {
            return matches;
          },
          addEventListener: (_type, listener) => listeners.add(listener),
          removeEventListener: (_type, listener) => listeners.delete(listener),
        };
      },
    },
    setMatches(next: boolean): void {
      matches = next;
      for (const listener of listeners) listener();
    },
    listenerCount: () => listeners.size,
  };
}

test('the store follows the 20em query and drops its listener', () => {
  const media = fakeQuery(true);
  const store = createMediaQueryStore(media.host, NARROW_TEXT_QUERY);
  assert.equal(store.getSnapshot(), true);
  let notified = 0;
  const unsubscribe = store.subscribe(() => {
    notified += 1;
  });
  media.setMatches(false);
  assert.equal(notified, 1);
  assert.equal(store.getSnapshot(), false);
  unsubscribe();
  assert.equal(media.listenerCount(), 0);
  media.setMatches(true);
  assert.equal(notified, 1);
  assert.deepEqual(media.queries, ['(width < 20em)']);
});

test('with no matchMedia the snapshot is false and subscribing is a no-op', () => {
  const store = createMediaQueryStore(undefined, NARROW_TEXT_QUERY);
  assert.equal(store.getSnapshot(), false);
  assert.doesNotThrow(() => store.subscribe(() => undefined)());
});

test('an identifier moves whole when it fits and breaks only at its markers', () => {
  const css = readFileSync(new URL('../src/styles/components.css', import.meta.url), 'utf8');
  const rule = /\.prl-text-identifier\s*\{([^}]*)\}/u.exec(css)?.[1] ?? '';
  assert.match(rule, /display:\s*inline-block;/u);
  assert.match(rule, /max-inline-size:\s*100%;/u);
  assert.match(rule, /overflow-wrap:\s*normal;/u);
  assert.match(css, /\.prl-text-keep\s*\{\s*white-space:\s*nowrap;\s*\}/u);
});

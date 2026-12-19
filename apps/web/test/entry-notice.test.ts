/**
 * The entry notice restates the adult-audience sentence and asks nothing. A question, a form or a
 * declaration would make "It does not ask your age" false and rebuild the gate removed in 54cf415d.
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { NOTICE_CLOSED_KEY } from '../src/lib/entry-notice.ts';
import { ADULT_NOTICE } from '../src/lib/legal-config.ts';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const read = (...parts: readonly string[]): string => readFileSync(join(SRC, ...parts), 'utf8');
const withoutComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$/gmu, '');

const COMPONENT = withoutComments(read('components', 'EntryNotice.tsx'));

/** What a reader can be shown: JSX text, string literals and the constant the notice renders. */
function readerText(source: string): readonly string[] {
  const jsx = [...source.matchAll(/>([^<>{}]+)</gu)].map((match) => match[1] ?? '');
  const literals = [...source.matchAll(/'([^'\n]*)'|"([^"\n]*)"/gu)].map(
    (match) => match[1] ?? match[2] ?? '',
  );
  return [...jsx, ...literals].map((text) => text.replace(/\s+/gu, ' ').trim()).filter((text) => text !== '');
}

function askingWords(source: string): readonly string[] {
  return [...source.matchAll(/\bconfirm\w*|\bdeclar\w*|\bI am\b|\bI'm\b|<form\b|<input\b|<select\b/giu)].map(
    (match) => match[0],
  );
}

describe('the entry notice asks nothing', () => {
  const text = [...readerText(COMPONENT), ADULT_NOTICE];

  it('renders the decided copy and the shared adult sentence', () => {
    const shown = text.join(' ');
    assert.ok(shown.includes('Read this first'), 'a sweep of nothing is not a pass');
    assert.match(COMPONENT, /<p>\{ADULT_NOTICE\}<\/p>/u);
    assert.ok(shown.includes('Carry on closes this notice and says nothing about you.'));
    assert.match(COMPONENT, /<a className="prl-entry-notice__action" href="about:blank" rel="noreferrer">/u);
  });

  it('has no question mark in anything a reader can see', () => {
    assert.deepEqual(
      text.filter((piece) => piece.includes('?')),
      [],
    );
  });

  it('has no confirmation, declaration, form or input', () => {
    assert.deepEqual(askingWords(COMPONENT), []);
    assert.deepEqual(askingWords(ADULT_NOTICE), []);
  });

  it('catches a question, a declaration and a form', () => {
    assert.deepEqual(
      readerText('<p>Are you an adult?</p>').filter((piece) => piece.includes('?')),
      ['Are you an adult?'],
    );
    assert.deepEqual(askingWords("<button>I am 18</button><form><input type='checkbox' />"), [
      'I am',
      '<form',
      '<input',
    ]);
    assert.deepEqual(askingWords('Please confirm you are an adult. I declare it.'), ['confirm', 'declare']);
  });
});

describe('the closed marker stays in session storage', () => {
  const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((entry) =>
    /\.tsx?$/u.test(entry),
  );
  const uses = files.flatMap((file) =>
    withoutComments(read(file))
      .split('\n')
      .filter((line) => line.includes('NOTICE_CLOSED_KEY') || line.includes(NOTICE_CLOSED_KEY))
      .map((line) => ({ file: relative(SRC, join(SRC, file)), line: line.trim() })),
  );
  const ALLOWED = [
    /^export const NOTICE_CLOSED_KEY = 'prl\.notice\.closed';$/u,
    /^import \{ NOTICE_CLOSED_KEY \} from '@\/lib\/entry-notice\.ts';$/u,
    /\b(?:readStorage|writeStorage)\('sessionStorage', NOTICE_CLOSED_KEY\b/u,
    /in this tab \(\{codeKey\('prl\.notice\.closed'\)\}/u,
  ];

  it('is read and written only through sessionStorage', () => {
    const calls = uses.filter(({ line }) => /\b(?:readStorage|writeStorage)\(/u.test(line));
    assert.ok(calls.length >= 2, `found ${String(calls.length)} storage calls with the key`);
    assert.deepEqual(
      uses.filter(({ line }) => !ALLOWED.some((pattern) => pattern.test(line))),
      [],
    );
  });

  it('/privacy says where it is kept and that it says nothing about the reader', () => {
    assert.ok(
      read('app', 'privacy', 'page.tsx')
        .replace(/\s+/gu, ' ')
        .includes(
          "{codeKey('prl.notice.closed')}{' '} in session storage). It records that the notice was closed, " +
            'nothing about you, is not sent anywhere, and is gone when you close the tab.',
        ),
    );
  });

  it('is never a cookie and never sent anywhere', () => {
    for (const source of [COMPONENT, withoutComments(read('lib', 'entry-notice.ts'))]) {
      assert.doesNotMatch(source, /document\.cookie|localStorage|\bfetch\(|sendBeacon|XMLHttpRequest/u);
    }
  });
});

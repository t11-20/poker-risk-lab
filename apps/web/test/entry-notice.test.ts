/**
 * The entry notice restates the adult-audience sentence and asks nothing. A question, a form or a
 * declaration would make "It does not ask your age" false and rebuild the gate removed in 54cf415d.
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { ReactElement } from 'react';
import { markupTree } from '../../../packages/ui/test/support/markup-tree.ts';
import { NOTICE_CLOSED_KEY } from '../src/lib/entry-notice.ts';
import { ADULT_NOTICE } from '../src/lib/legal-config.ts';
import { namedAges, visibleDisclosure, visibleProse } from './legal-disclosure.ts';
import { importPage, markup } from './page-render.ts';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const read = (...parts: readonly string[]): string => readFileSync(join(SRC, ...parts), 'utf8');
const withoutComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$/gmu, '');

const COMPONENT = withoutComments(read('components', 'EntryNotice.tsx'));

function askingWords(source: string): readonly string[] {
  return [...source.matchAll(/\bconfirm\w*|\bdeclar\w*|\bI am\b|\bI'm\b|<form\b|<input\b|<select\b/giu)].map(
    (match) => match[0],
  );
}

describe('the entry notice asks nothing', () => {
  it('renders the decided copy and the shared adult sentence', async () => {
    const { EntryNoticeDialog } = await importPage<{
      EntryNoticeDialog: (props: { titleId: string; bodyId: string; onClose: () => void }) => ReactElement;
    }>('../src/components/EntryNotice.tsx');
    const html = markup(
      EntryNoticeDialog({
        titleId: 'notice-title',
        bodyId: 'notice-body',
        // The sweep reads the markup. Nothing in it is clicked.
        onClose: () => undefined,
      }),
    );
    const root = markupTree(html);
    const prose = visibleProse(root);
    assert.ok(prose.includes('Read this first'), 'a sweep of nothing is not a pass');
    visibleDisclosure(root, ADULT_NOTICE, 'the entry notice');
    assert.ok(prose.includes('Carry on closes this notice and says nothing about you.'));
    assert.equal(prose.includes('Carry on Leave Carry on'), false);
    assert.ok(html.includes('href="about:blank"'));
    assert.equal(prose.includes('?'), false);
    assert.deepEqual(namedAges(prose), []);
    assert.deepEqual(askingWords(prose), []);
    assert.deepEqual(askingWords(html), []);
  });

  it('an age a reader cannot see is not a naming, and one they can see is', () => {
    const hidden = markupTree(
      `<div><p class="prl-visually-hidden">you must be 18</p><p>Play money.</p></div>`,
    );
    assert.ok(namedAges(hidden.inner).length > 0, 'the hidden age is in the markup, or this proves nothing');
    assert.deepEqual(namedAges(visibleProse(hidden)), []);
    const closed = markupTree('<details><summary>More</summary><p>you must be 18</p></details>');
    assert.ok(visibleProse(closed).includes('More'), 'the summary of a closed details is still on the page');
    assert.deepEqual(namedAges(visibleProse(closed)), []);
    const summary = markupTree('<details><summary>you must be 18</summary><p>More</p></details>');
    assert.deepEqual(namedAges(visibleProse(summary)), ['must be 18']);
    assert.deepEqual(namedAges(visibleProse(markupTree('<p>you must be 18</p>'))), ['must be 18']);
  });

  it('keeps text after a void element and does not repeat or leak nested text', () => {
    const afterBreak = visibleProse(markupTree('<div><p>Play money.<br/>You must be 18 or over.</p></div>'));
    assert.ok(afterBreak.includes('Play money.'));
    assert.ok(afterBreak.includes('You must be 18 or over.'));
    const afterWordBreak = visibleProse(
      markupTree('<div><p>Play<wbr/>money. You must be 18 or over.</p></div>'),
    );
    assert.ok(afterWordBreak.includes('Play'));
    assert.ok(afterWordBreak.includes('money. You must be 18 or over.'));
    const afterImage = visibleProse(
      markupTree('<div><p>Before<img alt="eighteen"/>after the picture.</p></div>'),
    );
    assert.ok(afterImage.includes('Before'));
    assert.ok(afterImage.includes('after the picture.'));
    assert.ok(afterImage.includes('eighteen'));
    const nested = visibleProse(
      markupTree('<div><div class="prl-visually-hidden"><div>a</div>you must be 18</div><p>x</p></div>'),
    );
    assert.equal(nested.includes('you must be 18'), false);
    assert.equal(nested, 'x');
    const sameTag = visibleProse(markupTree('<div><div>Carry on Leave</div></div>'));
    assert.equal(sameTag, 'Carry on Leave');
  });

  it('reads an age or a question from an attribute assistive technology announces', () => {
    const labelled = visibleProse(
      markupTree('<div aria-label="Are you 18 or over?"><p>Play money.</p></div>'),
    );
    assert.ok(labelled.includes('Are you 18 or over?'));
    assert.ok(labelled.includes('?'));
    assert.ok(namedAges(labelled).length > 0);
  });

  it('catches a question, a declaration and a form', () => {
    assert.ok(visibleProse(markupTree('<p>Are you an adult?</p>')).includes('?'));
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

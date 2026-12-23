/** Lesson 3 draws the hand rankings open, from the one table the Play page and the bot also read. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { HAND_RANKINGS } from '@prl/contracts';
import type { ReactElement } from 'react';
import { importPage, markup, outage, withReaderRequest, withStubbedFetch } from './page-render.ts';

const lesson = await importPage<{
  default(props: { params: Promise<{ lessonId: string }> }): Promise<ReactElement>;
}>('../src/app/learn/[lessonId]/page.tsx');

it('shows nine hands with five cards each under "What beats what", and says the order', async () => {
  const html = await withStubbedFetch(
    () => outage(),
    () =>
      withReaderRequest('/learn/reading-the-board', {}, async () =>
        markup(await lesson.default({ params: Promise.resolve({ lessonId: 'reading-the-board' }) })),
      ),
  );
  const section = html.split('What beats what</h2>')[1]?.split('</h2>')[0] ?? '';
  assert.match(section, /^<div class="prl-hand-rankings"><p [^>]*>Strongest first\.<\/p><ol /u);
  assert.doesNotMatch(section, /<details/u, 'nothing to open');
  assert.equal(section.match(/<img[^>]* loading="lazy"/gu)?.length, 45);
  assert.deepEqual(
    [...section.matchAll(/<strong>\d\. ([^<]+)<\/strong><span>([^<]+)</gu)].map(([, ...row]) => row),
    HAND_RANKINGS.map((row) => [row.name, row.meaning]),
  );
  // The rows say only "Five in a row", so the ace has to be in the words under them.
  assert.match(section, /the ace plays high \(ten to ace\) or low \(ace to five\)/u);
});

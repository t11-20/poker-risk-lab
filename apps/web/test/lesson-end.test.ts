/** A lesson ends once: a plain list, the quiz in the only box, then one row of actions and one line of words. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { lessonsInReadingOrder } from '@prl/content';
import { API_PATHS } from '@prl/contracts';
import type { ReactElement } from 'react';
import { conditionPaths, declarationsOf } from '../../../packages/ui/test/support/css-math.ts';
import { read, styles } from './learn-shell-r3-support.ts';
import {
  type FetchAnswer,
  importPage,
  json,
  markup,
  withReaderRequest,
  withStubbedFetch,
} from './page-render.ts';

const { LEARN_LESSON_LIST_FIXTURE, lessonResponseFixture } = await import('../src/fixtures/learn.ts');
const lesson = await importPage<{
  default(props: { params: Promise<{ lessonId: string }> }): Promise<ReactElement>;
}>('../src/app/learn/[lessonId]/page.tsx');

const potOdds = lessonResponseFixture('pot-odds');
assert.ok(potOdds !== null && potOdds.quiz !== null && potOdds.glossary.length > 1);

/** The end of a lesson: everything after the reading sheet's last block. */
const renderEnd = (body: object = potOdds, id = 'pot-odds'): Promise<string> => {
  const answer: FetchAnswer = ({ url }) =>
    json(200, new URL(url).pathname === API_PATHS.lessons() ? LEARN_LESSON_LIST_FIXTURE : body);
  return withStubbedFetch(answer, () =>
    withReaderRequest(`/learn/${id}`, {}, async () => {
      const html = markup(await lesson.default({ params: Promise.resolve({ lessonId: id }) }));
      const end = html.indexOf('>What to remember</h2>');
      assert.ok(end > 0, 'no "What to remember" heading, so there is no end to read');
      return html.slice(end);
    }),
  );
};
const words = (html: string): string => html.replace(/<[^>]*>/gu, '').replace(/\s+/gu, ' ');

it('boxes the quiz and nothing else after the lesson text', async () => {
  const end = await renderEnd();
  assert.deepEqual(end.match(/class="prl-panel[ "][^"]*/gu), ['class="prl-panel prl-learn-quiz']);
});

it('runs what to remember, the quiz, the actions, then the words used', async () => {
  const end = await renderEnd();
  const order = ['</ul>', 'prl-learn-quiz"', 'prl-learn-read"', '>Mark as read', '>Next: ', '>Words used:'];
  const found = order.map((part) => end.indexOf(part));
  assert.ok(!found.includes(-1), `missing ${String(order[found.indexOf(-1)])}`);
  assert.deepEqual(
    found,
    [...found].sort((a, b) => a - b),
  );
  assert.doesNotMatch(end.slice(0, end.indexOf('</ul>')), /prl-index|<ol/u, 'the list carries no numbers');
});

it('makes marking the main button of an unread lesson, beside a plain link that goes on without it', async () => {
  const end = await renderEnd();
  const row = /<div class="prl-btn-row">((?:(?!<\/div>).)*?Mark as read.*?)<\/div>/u.exec(end)?.[1] ?? '';
  const [, button = '', title] =
    /^(<button[^>]*class="prl-btn prl-btn--primary[^"]*"[^>]*>.*<\/button>)<a class="prl-learn-read__skip" href="\/learn\/expected-value">Next: ([^<]+)<\/a>$/u.exec(
      row,
    ) ?? [];
  assert.ok(title !== undefined, row);
  // The visible words come first, so speech input that says them finds the button (WCAG 2.5.3).
  assert.equal(words(button), `Mark as read and continue: ${title}`);
});

it('says the words used in one line of glossary links', async () => {
  const end = await renderEnd();
  const line = /<p class="prl-learn-words">.*?<\/p>/u.exec(end)?.[0] ?? '';
  assert.equal(words(line), `Words used: ${potOdds.glossary.map(({ term }) => term).join(', ')}`);
  for (const { id } of potOdds.glossary) assert.ok(line.includes(`href="/learn/glossary#${id}"`), id);
  const paths = conditionPaths(read('../src/styles/learn.css').replace(/\/\*[\s\S]*?\*\//gu, ''));
  assert.ok(paths.length > 2, 'a sweep of nothing is not a pass');
  for (const media of [[], ...paths]) {
    const link = declarationsOf(styles('learn', ...media), '.prl-learn-words a');
    assert.equal(link.get('min-block-size'), 'var(--prl-target-min)', media.join(' '));
  }
});

it('leaves out the quiz or the words where there are none, and ends the last lesson in the Lab', async () => {
  const bare = await renderEnd({ ...potOdds, quiz: null, glossary: [] });
  assert.doesNotMatch(bare, /prl-panel|Words used/u);
  assert.match(bare, />Mark as read and continue</u);

  const lastId = lessonsInReadingOrder().at(-1)?.id ?? '';
  const last = await renderEnd({ ...potOdds, lesson: { ...potOdds.lesson, id: lastId } }, lastId);
  assert.match(last, /href="\/lab">Next: Practise in the Lab<\/a>/u);
  assert.match(last, />Mark as read and continue<span class="prl-visually-hidden">: Practise in the Lab</u);
});

it('keeps the unboxed end on the text edge of the sheet above it, under one line', () => {
  const learn = styles('learn');
  for (const block of ['.prl-learn-takeaways', '.prl-learn-lesson__end']) {
    assert.equal(declarationsOf(learn, block).get('padding-inline'), 'var(--prl-learn-sheet-x)', block);
  }
  assert.equal(
    declarationsOf(learn, '.prl-learn-lesson__end').get('border-block-start'),
    'var(--prl-hairline)',
  );
});

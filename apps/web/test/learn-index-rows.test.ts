/** The index is one list per level: hairlines instead of cards, and a row that is one link. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { API_PATHS } from '@prl/contracts';
import type { ReactElement } from 'react';
import { conditionPaths, declarationsOf } from '../../../packages/ui/test/support/css-math.ts';
import { read, styles } from './learn-shell-r3-support.ts';
import { importPage, json, markup, outage, withReaderRequest, withStubbedFetch } from './page-render.ts';

const { LEARN_LESSON_LIST_FIXTURE } = await import('../src/fixtures/learn.ts');
const learn = await importPage<{ default(): Promise<ReactElement> }>('../src/app/learn/page.tsx');
const LESSONS = LEARN_LESSON_LIST_FIXTURE.lessons.map((summary) => ({
  ...summary,
  completed: summary.id === 'hand-flow',
}));

const render = (cookies: Readonly<Record<string, string>>, live = true): Promise<string> =>
  withStubbedFetch(
    (call) =>
      live && new URL(call.url).pathname === API_PATHS.lessons() ? json(200, { lessons: LESSONS }) : outage(),
    () => withReaderRequest('/learn', cookies, async () => markup(await learn.default())),
  );
const rowsOf = (html: string): string[] => {
  const rows = html.match(/<li class="prl-learn-entry">.*?<\/li>/gu) ?? [];
  assert.equal(rows.length, LESSONS.length, 'a sweep of nothing is not a pass');
  return rows;
};
const words = (html: string): string => html.replace(/<[^>]*>/gu, '').replaceAll('&#x27;', "'");
const nameOf = (row: string): string => words(/<a [^>]*>.*?<\/a>/u.exec(row)?.[0] ?? '');

it('draws one list for each level', async () => {
  const html = await render({});
  assert.equal(html.match(/<ul class="prl-learn-group__entries">/gu)?.length, 3);
  assert.equal(html.match(/class="prl-learn-group"/gu)?.length, 3);
});

it('makes each row one link, named by its number and title', async () => {
  for (const [index, row] of rowsOf(await render({})).entries()) {
    assert.equal(row.match(/<a /gu)?.length, 1, row);
    const id = /href="\/learn\/([^"]+)"/u.exec(row)?.[1];
    const summary = LESSONS.find((entry) => entry.id === id);
    assert.ok(summary !== undefined, `no lesson behind ${String(id)}`);
    assert.equal(nameOf(row), `Lesson ${String(index + 1)}: ${summary.title}`);
    assert.ok(words(row).includes(`${String(summary.estimatedMinutes)} min`), 'the row gives its length');
    assert.doesNotMatch(row, /prl-chip|Read first/u);
  }
});

it('says a lesson is read in the row and in its name, and only for a known reader', async () => {
  const known = rowsOf(await render({ prl_session: 'test-reader' }));
  const read = known.filter((row) => row.includes('✓ read'));
  assert.deepEqual(read.map(nameOf), [known.map(nameOf).find((name) => name.endsWith(', read'))]);
  assert.match(read[0] ?? '', /href="\/learn\/hand-flow"/u);
  assert.match(
    read[0] ?? '',
    /aria-hidden="true">✓ read</u,
    'the name says it, so the mark is not read twice',
  );
  for (const row of rowsOf(await render({}))) assert.doesNotMatch(row, /✓|, read/u);
});

it('keeps the sentence on a lesson the bundled copy cannot open', async () => {
  const pending = rowsOf(await render({}, false)).filter((row) => row.includes('prl-learn-entry__pending'));
  assert.ok(pending.length > 0 && pending.length < LESSONS.length);
});

it('has no band of figures', async () => {
  assert.doesNotMatch(await render({}), /prl-metric|prl-learn-page__figures/u);
});

it('splits rows with a hairline, at least 44px high and one to a line at every width', () => {
  const paths = conditionPaths(read('../src/styles/learn.css').replace(/\/\*[\s\S]*?\*\//gu, ''));
  assert.ok(paths.length > 2, 'a sweep of nothing is not a pass');
  for (const media of [[], ...paths]) {
    const css = styles('learn', ...media);
    const row = declarationsOf(css, '.prl-learn-entry');
    const at = media.join(' ') || 'every width';
    assert.equal(row.get('min-block-size'), 'var(--prl-target-min)', at);
    for (const box of ['border', 'border-radius']) assert.equal(row.has(box), false, `${box} at ${at}`);
    const list = declarationsOf(css, '.prl-learn-group__entries');
    assert.equal(list.get('grid-template-columns') ?? 'minmax(0, 1fr)', 'minmax(0, 1fr)', at);
    assert.equal(
      declarationsOf(css, '.prl-learn-entry + .prl-learn-entry').get('border-block-start'),
      'var(--prl-hairline)',
      at,
    );
  }
});

it('sets the minutes under the title on a phone, and beside it from 37.5em', () => {
  const title = '.prl-learn-entry__body';
  assert.equal(declarationsOf(styles('learn'), title).get('grid-template-columns'), 'minmax(0, 1fr)');
  const wide = styles('learn', '(min-width: 37.5em)');
  assert.equal(declarationsOf(wide, title).get('grid-template-columns'), 'minmax(0, 1fr) fit-content(8rem)');
  assert.equal(declarationsOf(wide, '.prl-learn-entry__meta').get('grid-column'), '2');
});

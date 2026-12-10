import assert from 'node:assert/strict';
import { it } from 'node:test';
import { API_PATHS } from '@prl/contracts';
import type { ReactElement } from 'react';
import { declarationsOf, withMedia } from '../../../packages/ui/test/support/css-math.ts';
import { read, styles } from './learn-shell-r3-support.ts';
import { importPage, json, markup, withReaderRequest, withStubbedFetch } from './page-render.ts';

const { LEARN_LESSON_LIST_FIXTURE, lessonResponseFixture } = await import('../src/fixtures/learn.ts');
const learn = await importPage<{ default(): Promise<ReactElement> }>('../src/app/learn/page.tsx');
const lesson = await importPage<{
  default(props: { params: Promise<{ lessonId: string }> }): Promise<ReactElement>;
}>('../src/app/learn/[lessonId]/page.tsx');

const live = (url: string) => {
  const path = new URL(url).pathname;
  if (path === API_PATHS.lessons()) return json(200, LEARN_LESSON_LIST_FIXTURE);
  const id = path.split('/').at(-1) ?? '';
  return json(200, lessonResponseFixture(id));
};
const renderIndex = () =>
  withStubbedFetch(
    (call) => live(call.url),
    () => withReaderRequest('/learn', {}, async () => markup(await learn.default())),
  );
const renderLesson = (id: string) =>
  withStubbedFetch(
    (call) => live(call.url),
    () =>
      withReaderRequest(`/learn/${id}`, {}, async () =>
        markup(await lesson.default({ params: Promise.resolve({ lessonId: id }) })),
      ),
  );
const uncommented = (path: string) => read(path).replace(/\/\*[\s\S]*?\*\//gu, '');
const value = (sheet: string, selector: string, property: string) =>
  declarationsOf(sheet, selector).get(property);

it('lays glossary entries and lesson cards two to a row from 48em, not from 80em', () => {
  for (const selector of ['.prl-learn-group__entries', '.prl-learn-glossary__entries']) {
    assert.equal(value(styles('learn'), selector, 'grid-template-columns'), 'minmax(0, 1fr)');
    assert.equal(
      value(styles('learn', '(min-width: 37.5em)', '(min-width: 48em)'), selector, 'grid-template-columns'),
      'repeat(2, minmax(0, 1fr))',
      `${selector} is still one column on a tablet`,
    );
  }
});

it('points at the first lesson once on the curriculum index', async () => {
  const html = await renderIndex();
  assert.equal(html.match(/>Read lesson 01<\/a>/gu)?.length, 1, 'the start panel keeps the one action');
  assert.match(html, /class="prl-btn prl-btn--primary prl-btn--md" href="\/learn\/[^"]+">Read lesson 01/u);
  assert.doesNotMatch(html, /start here|data-start/u, 'the card below repeats the panel');
  assert.doesNotMatch(html, /no way to know that/u, 'the third lead already says so');
  assert.match(html, /does not know which lessons you have already finished/u);
  assert.doesNotMatch(read('../src/components/Onboarding.tsx'), /Suggested first lesson|startHref/u);
  const leads = styles('learn');
  assert.equal(
    value(leads, '.prl-learn-page__lead + .prl-learn-page__lead', 'font-size'),
    'var(--prl-type-body)',
  );
});

it('fills only the Play call to action with the accent in the header', () => {
  const nav = uncommented('../src/styles/nav.css');
  const globals = uncommented('../src/app/globals.css');
  const current = '.prl-nav--pill .prl-nav__link[aria-current="page"]';
  const chosen = '.prl-theme__input:checked + .prl-theme__word';
  for (const [sheet, selector] of [
    [nav, current],
    [nav, `${current}:hover`],
    [globals, chosen],
  ] as const) {
    const rules = declarationsOf(withMedia(sheet), selector);
    assert.equal(rules.get('background-color'), 'var(--prl-surface-active)', selector);
    assert.equal(rules.get('color'), 'var(--prl-text)', selector);
  }
  assert.equal(
    declarationsOf(withMedia(nav), '.prl-pillbar__cta').get('background-color'),
    'var(--prl-accent-fill)',
  );
  // The ring keeps `--prl-focus-color` from base.css: the white override was only for the accent fill.
  assert.equal(
    declarationsOf(withMedia(globals), '.prl-theme__input:checked:focus-visible + .prl-theme__word').size,
    0,
  );
  assert.equal(declarationsOf(withMedia(nav), `${current}:focus-visible`).size, 0);
});

it('ends a lesson with one primary action and the glossary as a link', async () => {
  const html = await renderLesson('pot-odds');
  const end = html.slice(html.indexOf('I have finished') - 400);
  assert.match(end, /class="prl-btn prl-btn--secondary[^"]*"[^>]*>I have finished/u);
  assert.equal(end.match(/prl-btn--primary/gu)?.length, 1, 'only "Next" is primary');
  assert.match(end, /class="prl-learn-lesson__foot-link" href="\/learn\/glossary">Open the glossary/u);
  const foot = styles('learn');
  assert.equal(value(foot, '.prl-learn-lesson__foot-link', 'min-block-size'), 'var(--prl-target-min)');
});

it('spans a lesson definition across the sheet wherever its term sits', () => {
  const learnCss = styles('learn');
  assert.equal(value(learnCss, '.prl-learn-lesson__blocks', 'container'), 'prl-learn-sheet / inline-size');
  for (const host of ['.prl-learn-prose', '.prl-learn-lesson__list', '.prl-callout']) {
    const panel = `.prl-learn-lesson__blocks > ${host} .prl-term__panel`;
    assert.equal(value(learnCss, panel, 'inline-size'), '100cqi', panel);
    assert.equal(value(learnCss, panel, 'inset-inline'), 'var(--prl-learn-term-shift, 0) auto', panel);
  }
  assert.equal(
    value(learnCss, '.prl-learn-lesson__list', '--prl-learn-term-shift'),
    'calc(-1 * var(--prl-learn-list-indent))',
  );
  assert.equal(
    value(learnCss, '.prl-learn-lesson__list', 'padding-inline-start'),
    'var(--prl-learn-list-indent)',
  );
});

it('draws the calculator inputs and formula as wells the reader can see', () => {
  const learnCss = styles('learn');
  for (const selector of ['.prl-learn-calc__inputs', '.prl-learn-calc .prl-formula']) {
    assert.equal(value(learnCss, selector, 'background-color'), 'var(--prl-surface-panel)', selector);
    assert.equal(value(learnCss, selector, 'border'), '1px solid var(--prl-line)', selector);
  }
});

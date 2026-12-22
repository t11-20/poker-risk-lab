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

for (const selector of ['.prl-learn-group__entries', '.prl-learn-glossary__entries']) {
  it(`lays ${selector} two to a row from 48em, and one below it`, () => {
    assert.equal(value(styles('learn'), selector, 'grid-template-columns'), 'minmax(0, 1fr)');
    assert.equal(
      value(styles('learn', '(min-width: 37.5em)'), selector, 'grid-template-columns'),
      'minmax(0, 1fr)',
    );
    assert.equal(
      value(styles('learn', '(min-width: 37.5em)', '(min-width: 48em)'), selector, 'grid-template-columns'),
      'repeat(2, minmax(0, 1fr))',
    );
  });
}

it('keeps the start panel as the one action, at md size', async () => {
  const html = await renderIndex();
  assert.equal(html.match(/>Read lesson 01<\/a>/gu)?.length, 1);
  assert.match(
    html,
    /class="prl-btn prl-btn--primary prl-btn--md"(?: data-tour="learn")? href="\/learn\/[^"]+">Read lesson 01/u,
  );
});

it('does not mark the first card again under the start panel', async () => {
  assert.doesNotMatch(await renderIndex(), /start here|data-start/u);
});

it('leaves the third lead to say the index cannot know an anonymous reader', async () => {
  const html = await renderIndex();
  assert.doesNotMatch(html, /no way to know that/u);
  assert.match(html, /does not know which lessons you have already finished/u);
});

it('drops the onboarding pointer to the first lesson', () => {
  assert.doesNotMatch(read('../src/components/Onboarding.tsx'), /Suggested first lesson|startHref/u);
});

it('sets only the first lead at the large size', () => {
  assert.equal(
    value(styles('learn'), '.prl-learn-page__lead + .prl-learn-page__lead', 'font-size'),
    'var(--prl-type-body)',
  );
});

const current = '.prl-nav--pill .prl-nav__link[aria-current="page"]';
const chosen = '.prl-theme__input:checked + .prl-theme__word';
for (const [file, selector] of [
  ['../src/styles/nav.css', current],
  ['../src/styles/nav.css', `${current}:hover`],
  ['../src/app/globals.css', chosen],
] as const) {
  it(`gives ${selector} the neutral active surface`, () => {
    const rules = declarationsOf(withMedia(uncommented(file)), selector);
    assert.equal(rules.get('background-color'), 'var(--prl-surface-active)');
    assert.equal(rules.get('color'), 'var(--prl-text)');
    // With the accent fill gone, the weight is the cue that does not rest on colour (WCAG 1.4.1).
    assert.equal(rules.get('font-weight'), 'var(--prl-weight-semibold)');
  });
}

it('keeps the accent fill on Play', () => {
  const nav = withMedia(uncommented('../src/styles/nav.css'));
  assert.equal(declarationsOf(nav, '.prl-pillbar__cta').get('background-color'), 'var(--prl-accent-fill)');
});

it('lets the focus ring on the neutral fills keep --prl-focus-color', () => {
  const globals = withMedia(uncommented('../src/app/globals.css'));
  const nav = withMedia(uncommented('../src/styles/nav.css'));
  assert.equal(declarationsOf(globals, '.prl-theme__input:checked:focus-visible + .prl-theme__word').size, 0);
  assert.equal(declarationsOf(nav, `${current}:focus-visible`).size, 0);
});

it('makes the finish button secondary, so "Next" is the one primary', async () => {
  const html = await renderLesson('pot-odds');
  const end = html.slice(html.indexOf('I have finished') - 400);
  assert.match(end, /class="prl-btn prl-btn--secondary[^"]*"[^>]*>I have finished/u);
  assert.equal(end.match(/prl-btn--primary/gu)?.length, 1);
});

it('links the glossary from the lesson foot as text with a 44px target', async () => {
  const html = await renderLesson('pot-odds');
  assert.match(html, /class="prl-learn-lesson__foot-link" href="\/learn\/glossary">Open the glossary/u);
  assert.equal(
    value(styles('learn'), '.prl-learn-lesson__foot-link', 'min-block-size'),
    'var(--prl-target-min)',
  );
});

it('makes the lesson sheet the query container a definition sizes against', () => {
  assert.equal(
    value(styles('learn'), '.prl-learn-lesson__blocks', 'container'),
    'prl-learn-sheet / inline-size',
  );
});

for (const [host, shift] of [
  ['.prl-learn-prose', undefined],
  ['.prl-learn-lesson__list', 'calc(-1 * var(--prl-learn-list-indent))'],
] as const) {
  it(`spans a definition in ${host} across the sheet's column`, () => {
    const learnCss = styles('learn');
    const panel = `.prl-learn-lesson__blocks > ${host} .prl-term__panel`;
    assert.equal(value(learnCss, panel, 'inline-size'), '100cqi');
    assert.equal(value(learnCss, panel, 'inset-inline'), 'var(--prl-learn-term-shift, 0) auto');
    assert.equal(value(learnCss, host, '--prl-learn-term-shift'), shift);
  });
}

// At 390px with 300% text a fixed default-padding shift put a callout's definition 7px off the screen.
for (const conditions of [[], ['(width < 20em)'], ['(width < 20em)', '(width < 10em)']]) {
  it(`shifts a callout definition by the callout padding at ${conditions.at(-1) ?? 'full width'}`, () => {
    const components = withMedia(
      uncommented('../../../packages/ui/src/styles/components.css'),
      ...conditions,
    );
    const callout = declarationsOf(components, '.prl-callout');
    const padding = callout.get('padding-inline') ?? callout.get('padding');
    assert.ok(padding !== undefined && !padding.includes(' '), `callout padding-inline: ${padding}`);
    const learnCss = styles('learn', ...conditions);
    const owner = '.prl-learn-lesson__blocks > .prl-callout';
    assert.equal(value(learnCss, `${owner} .prl-term__panel`, 'inline-size'), '100cqi');
    assert.equal(value(learnCss, owner, '--prl-learn-term-shift'), `calc(-1 * (${padding} + 1px))`);
  });
}

it('indents a lesson list by the amount a definition in it shifts back', () => {
  assert.equal(
    value(styles('learn'), '.prl-learn-lesson__list', 'padding-inline-start'),
    'var(--prl-learn-list-indent)',
  );
});

for (const selector of ['.prl-learn-calc__inputs', '.prl-learn-calc .prl-formula']) {
  it(`draws ${selector} as a panel-coloured well with a visible edge`, () => {
    const learnCss = styles('learn');
    assert.equal(value(learnCss, selector, 'background-color'), 'var(--prl-surface-panel)');
    assert.equal(value(learnCss, selector, 'border'), '1px solid var(--prl-line)');
  });
}

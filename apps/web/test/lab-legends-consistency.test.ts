import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { ReactElement } from 'react';
import {
  conditionPaths,
  declarationsOf,
  evaluateCss,
  withMedia,
} from '../../../packages/ui/test/support/css-math.ts';
import { importPage, markup, outage, withAnonymousRequest, withStubbedFetch } from './page-render.ts';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const read = (...parts: string[]): string => readFileSync(join(SRC, ...parts), 'utf8');
const uncomment = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//gu, '');

function declarations(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const match = new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`, 'u').exec(uncomment(css));
  assert.ok(match !== null, `no rule for ${selector}`);
  return match[1] ?? '';
}

describe('one page head across Lab and Legends', () => {
  const lab = read('styles', 'lab.css');
  const page = read('styles', 'page.css');
  const legends = read('styles', 'legends.css');

  it('Lab inherits the shared head padding across the route styles (REGRESSION)', () => {
    const head = '.prl-page-head';
    const css = uncomment(`${page}\n${lab}`);
    for (const conditions of [[], ...conditionPaths(css)]) {
      const active = withMedia(css, ...conditions);
      assert.ok(declarationsOf(active, head).has('padding-block'), 'the shared head needs block padding');
      for (const [, list = ''] of active.matchAll(/([^{}]+)\{[^{}]*\}/gu)) {
        for (const selector of list.split(',').map((part) => part.trim())) {
          const subject = selector.split(/[\s>+~]+/u).at(-1) ?? '';
          if (selector === head || !/\.prl-page-head(?![\w-])|^header\b/u.test(subject)) continue;
          const overrides = [...declarationsOf(active, selector).keys()].filter((key) =>
            /^padding(?:-|$)/u.test(key),
          );
          assert.deepEqual(overrides, [], `${selector} overrides shared head padding`);
        }
      }
    }
  });

  it('at desktop width the standfirst starts on the title line (REGRESSION)', () => {
    const uiStyle = (name: string) =>
      uncomment(read('..', '..', '..', 'packages', 'ui', 'src', 'styles', name));
    const tokens = declarationsOf(uiStyle('tokens.css'), ':root');
    for (const [name, value] of tokens) {
      tokens.set(
        name,
        value.replace(/([\d.]+)rem\b/gu, (_, rem: string) => `${16 * Number(rem)}px`),
      );
    }
    const px = (value: string | undefined): number => {
      assert.ok(value, 'a rule that determines the title position is missing');
      return evaluateCss(value, tokens);
    };
    const desktop = withMedia(uncomment(page), '(min-width: 62.5em)');
    const standfirst = '.prl-page-head__standfirst';
    const plain = declarationsOf(desktop, standfirst);
    assert.equal(px(plain.get('margin-block-start')), 0, 'a title-first head starts on the first row');
    assert.match(plain.get('grid-row') ?? '', /^1 \//u);

    const eyebrow = declarationsOf(uiStyle('components.css'), '.prl-eyebrow');
    const inheritedLineHeight = declarationsOf(uiStyle('base.css'), 'body').get('line-height');
    const titleTop =
      px(eyebrow.get('font-size')) * px(eyebrow.get('line-height') ?? inheritedLineHeight) +
      px(declarationsOf(desktop, '.prl-page-head > .prl-eyebrow').get('margin-block-end')) +
      px(declarationsOf(desktop, '.prl-page-head').get('gap'));
    const eyebrowHead = `:where(.prl-page-head:has(> .prl-eyebrow:first-child)) > ${standfirst}`;
    const offset = px(declarationsOf(desktop, standfirst, eyebrowHead).get('margin-block-start'));
    assert.ok(Math.abs(offset - titleTop) <= 1, `standfirst at ${offset}px, title at ${titleTop}px`);

    const labelHead = `:where(.prl-page-head:has(> .prl-label:first-child)) > ${standfirst}`;
    const labelled = declarationsOf(desktop, standfirst, labelHead);
    assert.match(labelled.get('grid-row') ?? '', /^2 \//u, 'a label-first head puts the title in row two');
    assert.equal(px(labelled.get('margin-block-start')), 0);
  });

  it('the page head and the Legends head close on the same strong rule (REGRESSION)', () => {
    const border = /border-block-end: ([^;]+);/u;
    assert.equal(border.exec(declarations(page, '.prl-page-head'))?.[1], 'var(--prl-hairline-strong)');
    assert.equal(border.exec(declarations(legends, '.prl-legend-head'))?.[1], 'var(--prl-hairline-strong)');
  });

  it('the eyebrow sits 12px over the title in both heads (REGRESSION)', () => {
    // The page head's 8px gap plus the eyebrow's margin; Legends' head spaces its children 12px.
    assert.match(declarations(page, '.prl-page-head'), /gap: var\(--prl-space-4\);/u);
    assert.match(
      declarations(page, '.prl-page-head > .prl-eyebrow'),
      /margin-block-end: var\(--prl-space-2\);/u,
    );
    assert.match(declarations(legends, '.prl-legend-head'), /gap: var\(--prl-space-5\);/u);
  });

  it('puts the Lab navigation landmark and its shortcuts inside the head (REGRESSION)', async () => {
    const { default: labPage } = await importPage<{
      default(props: { searchParams: Promise<Record<string, string>> }): Promise<ReactElement>;
    }>('../src/app/lab/page.tsx');
    const html = await withStubbedFetch(outage, () =>
      withAnonymousRequest('/lab', async () => markup(await labPage({ searchParams: Promise.resolve({}) }))),
    );
    const header = /<header class="prl-page-head">([\s\S]*?)<\/header>/u.exec(html)?.[1] ?? '';
    const nav = /<nav aria-label="Lab navigation"[^>]*>([\s\S]*?)<\/nav>/u.exec(header)?.[1];
    assert.ok(nav, 'no Lab navigation landmark inside the page head');
    assert.match(nav, /href="\/lab\/spots\/edit"/u);
    assert.match(nav, /href="\/lab\/spots"/u);
  });

  it('links the eyebrow of each Legends subpage back to AI Legends', async () => {
    const routes = ['/compare', '/hand-review', '/hand-review/demo', '/[profileId]'];
    for (const route of routes) {
      const { default: render } = await importPage<{
        default(props: {
          params: Promise<{ profileId: string }>;
          searchParams: Promise<Record<string, string>>;
        }): ReactElement | Promise<ReactElement>;
      }>(`../src/app/legends${route}/page.tsx`);
      const html = await withStubbedFetch(outage, async () =>
        markup(
          await render({
            params: Promise.resolve({ profileId: 'adaptive-exploiter' }),
            searchParams: Promise.resolve({}),
          }),
        ),
      );
      assert.match(
        html,
        /<p class="prl-eyebrow"><a class="prl-crumb" href="\/legends">AI Legends<\/a><\/p>/u,
        route,
      );
    }
  });
});

describe('a saved spot is drawn as a Lab card', () => {
  const lab = read('styles', 'lab.css');
  const spots = read('styles', 'spot-editor.css');
  const pick = (css: string, selector: string, property: string): string | undefined =>
    new RegExp(`${property}: ([^;]+);`, 'u').exec(declarations(css, selector))?.[1];

  // The Lab card's own bottom padding is 0 because its footer bleeds; its top and sides are the value.
  it('with the Lab card padding and radius (REGRESSION)', () => {
    const labPadding = pick(lab, '.prl-lab-card', 'padding')?.split(' ')[0];
    assert.equal(pick(spots, '.prl-spot-list__item', 'padding'), labPadding);
    assert.equal(
      pick(spots, '.prl-spot-list__item', 'border-radius'),
      pick(lab, '.prl-lab-card', 'border-radius'),
    );
  });

  it('with an ink title that keeps its underline (REGRESSION)', () => {
    const link = declarations(spots, '.prl-spot-list__title a');
    assert.match(link, /color: var\(--prl-text\);/u);
    assert.doesNotMatch(link, /text-decoration/u);
    assert.equal(pick(spots, '.prl-spot-list__title a:hover', 'color'), 'var(--prl-accent-text)');
  });
});

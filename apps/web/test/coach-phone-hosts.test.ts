import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { HandReviewResponse } from '@prl/contracts';
import { createElement, type ReactElement } from 'react';
import { REVIEW_HAND_SHOWDOWN } from '../src/fixtures/review.ts';
import { buildHandReplay } from '../src/lib/hand-replay.ts';
import { attribute, elementName, nodesIn, parseTsx } from './mount-path.ts';
import { importPage, markup, outage, withStubbedFetch } from './page-render.ts';

const src = new URL('../src/', import.meta.url);
const hosts = {
  'app/legends/compare/page.tsx': true,
  'components/ScenarioStage.tsx': true,
  'components/SpotEditor.tsx': true,
  'components/HandReplay.tsx': false,
  'components/TableStage.tsx': false,
};

const panels = (html: string): string[] => html.match(/<div class="prl-coach(?=[" ])[^>]*>/gu) ?? [];
const isOptedIn = (panel: string): boolean => panel.includes('data-unnest-on-phone="true"');

it('names size buttons only at the table, the one Coach host with an action bar', async () => {
  const sized: Record<string, boolean> = {};
  for (const path of Object.keys(hosts)) {
    const tree = await parseTsx(readFileSync(new URL(path, src), 'utf8'), path);
    const panel = nodesIn(tree, (node) => node.type === 'JSXElement' && elementName(node) === 'CoachPanel');
    assert.equal(panel.length, 1, path);
    sized[path] = panel.some((element) => attribute(element, 'sizing') !== null);
  }
  assert.deepEqual(
    Object.keys(sized).filter((path) => sized[path]),
    ['components/TableStage.tsx'],
  );
});

describe('which Coach hosts opt in to unnesting on a phone', () => {
  it('checks the JSX of every host, including the editor and scenario branches that mount after hydration', async () => {
    const actual: Record<string, boolean[]> = {};
    for (const path of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
      if (!path.endsWith('.tsx')) continue;
      const source = readFileSync(new URL(path, src), 'utf8');
      if (!source.includes('<CoachPanel')) continue;
      const tree = await parseTsx(source, path);
      actual[path] = nodesIn(
        tree,
        (node) => node.type === 'JSXElement' && elementName(node) === 'CoachPanel',
      ).map((element) => attribute(element, 'unnestOnPhone')?.value === null);
    }
    assert.deepEqual(
      actual,
      Object.fromEntries(Object.entries(hosts).map(([path, optedIn]) => [path, [optedIn]])),
    );
  });

  it('opts in the rendered Legends comparison Coach', async () => {
    const compare = await importPage<{
      default(props: { searchParams: Promise<object> }): Promise<ReactElement>;
    }>('../src/app/legends/compare/page.tsx');
    const html = await withStubbedFetch(outage, async () =>
      markup(await compare.default({ searchParams: Promise.resolve({}) })),
    );
    assert.deepEqual(panels(html).map(isOptedIn), [true]);
  });

  it('leaves the /play phone sheet to its own styles', async () => {
    const play = await importPage<{
      default(props: { searchParams: Promise<{ state: string }> }): Promise<ReactElement>;
    }>('../src/app/play/page.tsx');
    const html = markup(await play.default({ searchParams: Promise.resolve({ state: 'decision' }) }));
    assert.match(html, /class="prl-play__coach-body"/u);
    assert.deepEqual(panels(html).map(isOptedIn), [false]);
  });

  it('keeps the /review replay Coach boxed', async () => {
    const replay = buildHandReplay(REVIEW_HAND_SHOWDOWN);
    const { HandReplay } = await importPage<{
      HandReplay(props: { review: HandReviewResponse; replay: typeof replay }): ReactElement;
    }>('../src/components/HandReplay.tsx');
    const html = markup(createElement(HandReplay, { review: REVIEW_HAND_SHOWDOWN, replay }));
    assert.deepEqual(panels(html).map(isOptedIn), [false]);
  });

  it('renders the pot odds lesson calculator without a Coach panel', async () => {
    const lesson = await importPage<{
      default(props: { params: Promise<{ lessonId: string }> }): Promise<ReactElement>;
    }>('../src/app/learn/[lessonId]/page.tsx');
    const html = await withStubbedFetch(outage, async () =>
      markup(await lesson.default({ params: Promise.resolve({ lessonId: 'pot-odds' }) })),
    );
    assert.match(html, /<h1[^>]*>Pot odds:/u);
    assert.deepEqual(panels(html), []);
  });
});

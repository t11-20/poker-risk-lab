import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scenarioById } from '@prl/content';
import { API_PATHS } from '@prl/contracts';
import type { ReactElement } from 'react';
import {
  importPage,
  json,
  markup,
  outage,
  sessionAnswer,
  withAnonymousRequest,
  withStubbedFetch,
} from './page-render.ts';

interface RouteProps {
  readonly params: Promise<Record<string, string>>;
  readonly searchParams: Promise<Record<string, string>>;
}

const KNOWN_SCENARIO = 'fl-same-cards-on-the-button';
const missing = () =>
  json(404, { error: { code: 'not_found', message: 'Missing resource', requestId: 'req_test' } });

for (const { name, route, params, query, href, crumb, label, response } of [
  {
    name: 'missing lesson',
    route: 'learn/[lessonId]',
    params: { lessonId: 'missing-lesson' },
    href: '/learn',
    crumb: 'Curriculum',
    label: 'Back to the curriculum',
  },
  {
    name: 'missing Lab scenario',
    route: 'lab/[scenarioId]',
    params: { scenarioId: 'missing-scenario' },
    href: '/lab',
    crumb: 'Scenario Lab',
    label: 'All scenarios',
  },
  {
    name: 'unrenderable Lab scenario',
    route: 'lab/[scenarioId]',
    params: { scenarioId: KNOWN_SCENARIO },
    href: '/lab',
    crumb: 'Scenario Lab',
    label: 'All scenarios',
    response: (path: string) => {
      assert.equal(path, API_PATHS.scenario(KNOWN_SCENARIO));
      const scenario = scenarioById(KNOWN_SCENARIO);
      assert.ok(scenario);
      return json(200, { scenario: { ...scenario, seats: [] }, analysis: {}, glossary: [] });
    },
  },
  {
    name: 'missing profile',
    route: 'legends/[profileId]',
    params: { profileId: 'missing-profile' },
    href: '/legends',
    crumb: 'AI Legends',
    label: 'All profiles',
  },
  {
    name: 'compare with an unknown scenario',
    route: 'legends/compare',
    query: { scenario: 'missing-spot' },
    href: '/legends',
    crumb: 'AI Legends',
    label: 'All profiles',
  },
  {
    name: 'compare whose scenario API returns 404',
    route: 'legends/compare',
    query: { scenario: KNOWN_SCENARIO },
    href: '/legends',
    crumb: 'AI Legends',
    label: 'All profiles',
    response: (path: string) => {
      if (path.endsWith('/auth/session')) return sessionAnswer();
      return path.endsWith('/legends/compare') ? missing() : outage();
    },
  },
  {
    name: 'missing Legends hand review',
    route: 'legends/hand-review',
    query: { hand: 'missing-hand' },
    href: '/legends',
    crumb: 'AI Legends',
    label: 'All profiles',
    response: (path: string) => {
      assert.equal(path, API_PATHS.legendHandComparison('missing-hand'));
      return missing();
    },
  },
] satisfies readonly {
  name: string;
  route: string;
  params?: Record<string, string>;
  query?: Record<string, string>;
  href: string;
  crumb: string;
  label: string;
  response?: (path: string) => Response | Error;
}[]) {
  test(`${name} offers its section first`, async () => {
    const page = await importPage<{ default(props: RouteProps): Promise<ReactElement> }>(
      `../src/app/${route}/page.tsx`,
    );
    const html = await withStubbedFetch(
      (call) => response?.(new URL(call.url).pathname) ?? outage(),
      () =>
        withAnonymousRequest(`/${route}`, async () =>
          markup(
            await page.default({
              params: Promise.resolve(params ?? {}),
              searchParams: Promise.resolve(query ?? {}),
            }),
          ),
        ),
    );
    const eyebrow = /<p class="prl-eyebrow">([\s\S]*?)<\/p>/u.exec(html)?.[1];
    assert.equal(eyebrow, `<a class="prl-crumb" href="${href}">${crumb}</a>`, name);
    const actions = /<p class="prl-btn-row">([\s\S]*?)<\/p>/u.exec(html)?.[1];
    assert.equal(
      actions,
      `<a class="prl-btn prl-btn--primary prl-btn--md" href="${href}">${label}</a>` +
        '<a class="prl-btn prl-btn--secondary prl-btn--md" href="/">Go to the home page</a>',
    );
  });
}

test('the plain 404 keeps its eyebrow and single home action', async () => {
  const page = await importPage<{ default(): ReactElement }>('../src/app/not-found.tsx');
  const html = markup(page.default());
  assert.match(html, /<p class="prl-label prl-label--strong">404<\/p>/u);
  const actions = /<p class="prl-btn-row">([\s\S]*?)<\/p>/u.exec(html)?.[1];
  assert.equal(actions, '<a class="prl-btn prl-btn--primary prl-btn--md" href="/">Go to the home page</a>');
});

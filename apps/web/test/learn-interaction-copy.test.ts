import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { it } from 'node:test';
import { createElement, type ReactElement } from 'react';
import { importPage, markup } from './page-render.ts';

const onboardingPath = '../src/components/Onboarding.tsx';
const lessonReadPath = '../src/components/LessonRead.tsx';
const components = [onboardingPath, lessonReadPath].map((path) => new URL(path, import.meta.url).href);
const react = JSON.stringify(import.meta.resolve('react'));
const seededReact = `data:text/javascript,${encodeURIComponent(`
  import { useState as reactUseState } from ${react};
  export * from ${react};
  let values = [];
  export function seed(...state) { values = state; }
  export function useState(initial) { return reactUseState(values.length ? values.shift() : initial); }
`)}`;
const { seed } = (await import(seededReact)) as { seed(...values: unknown[]): void };
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'react' && context.parentURL !== undefined && components.includes(context.parentURL)) {
      return { url: seededReact, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
const { Onboarding } = await importPage<{ Onboarding(): ReactElement | null }>(onboardingPath);
// The formatter picks up the process time zone when LessonRead first imports it.
const originalZone = process.env.TZ;
process.env.TZ = 'Asia/Singapore';
const { LessonRead } = await importPage<{
  LessonRead(props: { lessonId: string; lessonTitle: string; completed: boolean }): ReactElement;
}>(lessonReadPath).finally(() => {
  hook.deregister();
  if (originalZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalZone;
});

it('offers Skip before the last onboarding step and only one dismissal on the last step', () => {
  const render = (step: number) => {
    seed(true, step);
    return markup(createElement(Onboarding));
  };
  assert.match(render(0), />Skip<\/button>/u);
  assert.match(render(1), />Skip<\/button>/u);
  const last = render(2);
  assert.match(last, />Back<\/button>/u);
  assert.doesNotMatch(last, />Skip<\/button>/u);
  assert.match(last, />Got it, hide for good<\/button>/u);
});

it('announces one read confirmation with a minute-precise time and the original datetime', () => {
  const iso = '2026-12-10T22:19:53.000Z';
  seed(null, { state: 'recorded', completedAt: iso });
  const html = markup(
    createElement(LessonRead, { lessonId: 'pot-odds', lessonTitle: 'Pot odds', completed: false }),
  );
  const status = html.match(/role="status"[^>]*>(.*?)<\/p>/u)?.[1];
  assert.equal(
    status,
    `This lesson is marked read at <time dateTime="${iso}">11 Dec 2026, 06:19</time>. ` +
      '<a href="/record">See your record</a>.',
  );
});

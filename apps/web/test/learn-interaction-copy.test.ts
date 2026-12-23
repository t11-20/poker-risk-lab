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
const { LessonRead } = await importPage<{
  LessonRead(props: {
    lessonId: string;
    lessonTitle: string;
    completed: boolean;
    next: { href: string; title: string } | null;
  }): ReactElement;
}>(lessonReadPath).finally(() => hook.deregister());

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

const OUTS = { href: '/learn/next', title: 'Outs' };
const renderRead = (completed: boolean, next: typeof OUTS | null) =>
  markup(createElement(LessonRead, { lessonId: 'pot-odds', lessonTitle: 'Pot odds', completed, next }));

it('replaces the button with one short confirmation, and keeps Next', () => {
  seed(null, { state: 'recorded', completedAt: '2026-12-10T22:19:53.000Z' });
  const html = renderRead(false, OUTS);
  const status = html.match(/role="status"[^>]*>(.*?)<\/p>/u)?.[1];
  assert.equal(status, 'Read. <a href="/record">See your record</a>.');
  assert.doesNotMatch(html, /<button/u);
  assert.match(html, /<a class="prl-btn prl-btn--primary[^"]*" href="\/learn\/next">Next: Outs<\/a>/u);
});

it('says a failed save under the buttons, which stay', () => {
  seed(null, { state: 'unavailable' });
  const html = renderRead(false, OUTS);
  assert.match(
    html,
    /Mark as read and continue<.*<\/button><a class="prl-learn-read__skip" href="\/learn\/next">Next: Outs<\/a>.*role="status"[^>]*>That could not be confirmed/u,
  );
});

it('leaves no empty row on a read lesson with no next one', () => {
  assert.doesNotMatch(renderRead(true, null), /prl-btn-row/u);
  const alone = renderRead(false, null);
  assert.match(alone, /prl-btn-row.*Mark as read<span class="prl-visually-hidden">: Pot odds</u);
  assert.doesNotMatch(alone, /and continue|Next:/u);
});

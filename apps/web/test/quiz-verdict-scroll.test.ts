/**
 * A checked answer opens every option's note, which pushed the verdict below the screen, so a press
 * scrolls it in. Paging back remounts the question with its answer and must scroll nothing.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it, type TestContext } from 'node:test';
import { declarationsOf, withMedia } from '../../../packages/ui/test/support/css-math.ts';
import { beginQuizVerdictScroll } from '../src/lib/quiz-verdict-scroll.ts';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const runner = read('../src/components/QuizRunner.tsx').replace(
  /\{\/\*[\s\S]*?\*\/\}|\/\*[\s\S]*?\*\//gu,
  '',
);

const between = (from: string, to: string): string => {
  const start = runner.indexOf(from);
  const end = runner.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start, `"${from}" … "${to}" was not found in QuizRunner.tsx`);
  return runner.slice(start, end);
};

const status = between('function QuizVerdictStatus(', '\nexport function MultipleChoice(');

it('gives the verdict region a ref and a class for its scroll margin', () => {
  assert.match(
    status,
    /<div aria-live="polite" className="prl-learn-quiz__verdict-region" ref=\{region\} role="status">/u,
  );
});

it('starts on a new answer, and waits for the pending note to settle before realigning', () => {
  assert.match(status, /const shown = useRef\(answer\);/u, 'paging back must leave the viewport alone');
  const newAnswer = status.indexOf('if (answer === undefined || answer === shown.current) return;');
  const press = status.indexOf('beginQuizVerdictScroll(region.current, reduced)');
  const settled = status.indexOf("if (answer === undefined || resolved.source === 'pending') return;");
  assert.ok(newAnswer >= 0 && press > newAnswer && settled > press);
  assert.ok(status.indexOf('scroll?.settle(region.current)', settled) > settled);
  assert.match(status, /const reduced = usePrefersReducedMotion\(\);/u);
});

function scrollFixture(t: TestContext) {
  const readerWindow = Object.assign(new EventTarget(), { location: { hash: '#lesson-quiz' } });
  const checkButton = { focus: () => assert.fail('the verdict must never move focus') };
  const page = { activeElement: checkButton, documentElement: { clientHeight: 844 } };
  const styles = () => ({ scrollPaddingBlockStart: '141px' });
  for (const [key, value] of Object.entries({
    window: readerWindow,
    document: page,
    getComputedStyle: styles,
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original === undefined) Reflect.deleteProperty(globalThis, key);
      else Object.defineProperty(globalThis, key, original);
    });
  }
  const calls: ScrollIntoViewOptions[] = [];
  const region = Object.assign(new EventTarget(), {
    height: 200,
    getBoundingClientRect() {
      return { height: this.height };
    },
    scrollIntoView(options: ScrollIntoViewOptions) {
      calls.push(options);
    },
    focus: () => assert.fail('the verdict must never take focus'),
  });
  return { calls, region, readerWindow, page, checkButton };
}

for (const reduced of [false, true]) {
  it(`scrolls at the press and realigns the taller settled note with reduced motion ${reduced}`, (t) => {
    const { region, calls, page, checkButton } = scrollFixture(t);
    const behavior = reduced ? 'auto' : 'smooth';
    const element = region as unknown as HTMLElement;
    const scroll = beginQuizVerdictScroll(element, reduced);
    assert.deepEqual(calls, [{ block: 'nearest', behavior }], 'the pending verdict must be in view');
    assert.equal(page.activeElement, checkButton);

    region.height = 767;
    scroll.settle(element);
    assert.deepEqual(calls, [
      { block: 'nearest', behavior },
      { block: 'start', behavior },
    ]);
    assert.equal(page.activeElement, checkButton);
    scroll.settle(element);
    assert.equal(calls.length, 2, 'the settled verdict realigns only once');
  });
}

for (const event of ['wheel', 'touchmove', 'pointerdown', 'keydown']) {
  it(`keeps the reader's place if there is ${event} elsewhere before the reply`, (t) => {
    const { region, calls, readerWindow, page, checkButton } = scrollFixture(t);
    const element = region as unknown as HTMLElement;
    const scroll = beginQuizVerdictScroll(element, false);
    const pending = [{ block: 'nearest', behavior: 'smooth' }];
    assert.deepEqual(calls, pending);
    readerWindow.dispatchEvent(new Event(event));
    scroll.settle(element);
    assert.deepEqual(calls, pending, `${event} must cancel the settled scroll`);
    assert.equal(page.activeElement, checkButton);
  });
}

it('leaves focus where the reader moved it during the wait', (t) => {
  const { region, calls, page, checkButton } = scrollFixture(t);
  const element = region as unknown as HTMLElement;
  const scroll = beginQuizVerdictScroll(element, false);
  const nextButton = { ...checkButton };
  page.activeElement = nextButton;
  scroll.settle(element);
  assert.deepEqual(calls, [{ block: 'nearest', behavior: 'smooth' }]);
  assert.equal(page.activeElement, nextButton);
});

it('leaves the reader at the fragment they followed during the wait', (t) => {
  const { region, calls, readerWindow, page, checkButton } = scrollFixture(t);
  const element = region as unknown as HTMLElement;
  const scroll = beginQuizVerdictScroll(element, false);
  readerWindow.location.hash = '#takeaways';
  scroll.settle(element);
  assert.deepEqual(calls, [{ block: 'nearest', behavior: 'smooth' }]);
  assert.equal(page.activeElement, checkButton);
});

it('cleans up a pending scroll when its question leaves', (t) => {
  const { region, calls, page, checkButton } = scrollFixture(t);
  const element = region as unknown as HTMLElement;
  const scroll = beginQuizVerdictScroll(element, false);
  scroll.cancel();
  scroll.settle(element);
  assert.deepEqual(calls, [{ block: 'nearest', behavior: 'smooth' }]);
  assert.equal(page.activeElement, checkButton);
});

it('hands both graded runners the answer the press minted', () => {
  const calls = runner.match(/<QuizVerdictStatus [^>]*\/>/gu) ?? [];
  assert.equal(calls.length, 2, 'the multiple-choice and numeric runners each render one region');
  for (const call of calls) assert.match(call, /answer=\{answer\}/u);
});

it('keeps 24px under the region when it scrolls in', () => {
  const css = withMedia(read('../src/styles/learn.css').replace(/\/\*[\s\S]*?\*\//gu, ''));
  assert.equal(
    declarationsOf(css, '.prl-learn-quiz__verdict-region').get('scroll-margin-block-end'),
    'var(--prl-space-8)',
  );
});

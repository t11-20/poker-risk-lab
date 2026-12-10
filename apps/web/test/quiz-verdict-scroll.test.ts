/**
 * A checked answer opens every option's note, which pushed the verdict below the screen, so a press
 * scrolls it in. Paging back remounts the question with its answer and must scroll nothing.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { declarationsOf, withMedia } from '../../../packages/ui/test/support/css-math.ts';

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

const status = between('interface VerdictScroll', '\nexport function MultipleChoice(');

it('gives the verdict region a ref and a class for its scroll margin', () => {
  assert.match(
    status,
    /<div aria-live="polite" className="prl-learn-quiz__verdict-region" ref=\{region\} role="status">/u,
  );
});

it('scrolls the region in at the press and aligns it once more when the note settles', () => {
  const press = status.indexOf('scrollFrom.current = from;');
  const settled = status.indexOf("if (answer === undefined || resolved.source === 'pending') return;");
  assert.ok(press >= 0 && settled > press, 'the press and the settled verdict each have an effect');
  const first = status.indexOf('revealVerdict(region.current, from, reduced);', press);
  assert.ok(first > press && first < settled, 'a slow reply would leave the pending verdict off screen');
  assert.ok(
    status.indexOf('revealVerdict(region.current, from, reduced);', settled) > settled,
    'the settled note can be taller than the pending one',
  );
  assert.match(
    status,
    /scrollIntoView\(\{ block: fits \? 'nearest' : 'start', behavior: reduced \? 'auto' : 'smooth' \}\)/u,
  );
  assert.match(status, /const reduced = usePrefersReducedMotion\(\);/u);
});

it('scrolls only for a new answer while the reader stays at their own press', () => {
  assert.match(status, /const shown = useRef\(answer\);/u);
  assert.match(
    status,
    /if \(answer === undefined \|\| answer === shown\.current\) return;\s*shown\.current = answer;/u,
  );
  for (const event of ['wheel', 'touchmove', 'pointerdown', 'keydown']) {
    assert.ok(status.includes(`'${event}'`), `${event} from the reader must cancel the scroll`);
  }
  assert.match(status, /if \(element === null \|\| from\.intent\.signal\.aborted\) return;/u);
  assert.match(
    status,
    /if \(document\.activeElement !== from\.focus \|\| window\.location\.hash !== from\.fragment\) return;/u,
  );
  assert.doesNotMatch(status, /\.focus\(/u);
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

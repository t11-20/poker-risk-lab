/**
 * Checking an answer opens every option's note, which pushed the verdict and the focused button below
 * the screen (390x844: verdict at 994-1192). A press scrolls the verdict region in by its nearest edge;
 * paging back to an answered question remounts it with its answer and must move nothing. Source checks,
 * because these tests run with no DOM; the browser measurement is in the AA4 report.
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

const status = between('function QuizVerdictStatus(', '\nexport function MultipleChoice(');

it('gives the verdict region a ref and a class for its scroll margin', () => {
  assert.match(
    status,
    /<div aria-live="polite" className="prl-learn-quiz__verdict-region" ref=\{region\} role="status">/u,
  );
});

it('scrolls the region in by its nearest edge, following reduced motion', () => {
  assert.match(
    status,
    /region\.current\?\.scrollIntoView\(\{ block: 'nearest', behavior: reduced \? 'auto' : 'smooth' \}\)/u,
  );
  assert.match(status, /const reduced = usePrefersReducedMotion\(\);/u);
});

it('scrolls only for an answer minted after mount, so paging back or a restored place moves nothing', () => {
  assert.match(status, /const shown = useRef\(answer\);/u);
  assert.match(
    status,
    /if \(answer === undefined \|\| answer === shown\.current\) return;\s*shown\.current = answer;/u,
  );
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

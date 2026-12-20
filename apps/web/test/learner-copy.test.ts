/**
 * Copy a learner reads is written for a learner, not for whoever maintains the code. The listed files
 * are read with comments removed, and the phrases below are shapes of the defect, not the exact old
 * sentences. It is a list, not a sweep, because `/privacy` and `/terms` are a data inventory and a legal
 * document, where naming tables is the point.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { WS_CLOSE } from '@prl/contracts';
import { extractReaderChunks } from '../../../scripts/copy-budget/extract.mjs';
import { describeClose } from '../src/lib/table-socket.ts';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');

const FILES: readonly string[] = [
  'app/record/page.tsx',
  'components/UnitsReset.tsx',
  'app/record/DeleteAccount.tsx',
  'lib/record-data.ts',
  'lib/quiz-attempts.ts',
  'lib/lesson-reads.ts',
  'app/learn/page.tsx',
  'app/learn/[lessonId]/page.tsx',
  'app/learn/glossary/page.tsx',
  'components/LessonBlockRenderer.tsx',
  'components/LessonRead.tsx',
  'components/QuizRunner.tsx',
  'components/ScenarioStage.tsx',
  'app/legends/page.tsx',
  'app/legends/[profileId]/page.tsx',
  'app/legends/hand-review/page.tsx',
  'app/legends/hand-review/demo/page.tsx',
  'components/PostHandComparison.tsx',
  'components/DifficultyPicker.tsx',
  'lib/legends-data.ts',
  'app/lab/page.tsx',
  'app/lab/[scenarioId]/page.tsx',
  'app/lab/spots/page.tsx',
  'app/lab/spots/edit/page.tsx',
  'components/FoldEquityControl.tsx',
  'lib/consistency.ts',
  'lib/verdict-rule.ts',
  'app/review/page.tsx',
  'app/review/[handId]/page.tsx',
  'app/review/[handId]/error.tsx',
  'app/review/[handId]/ReviewNotFoundBody.tsx',
  'lib/deck-proof.ts',
  'lib/hand-ending.ts',
  'components/SpotEditor.tsx',
  'components/SpotList.tsx',
  'lib/checks.ts',
  'app/checks/page.tsx',
];

/** Developer-facing shapes. Each is something a learner was shown, or its near neighbour. */
const DEVELOPER_LANGUAGE: readonly RegExp[] = [
  /\bdatabase\b/iu,
  /\bserver[’']s\b/iu,
  /\bthe server (could not|stamped|said)/iu,
  /\bendpoint\b/iu,
  /\bsecurity token\b/iu,
  /\bthis deployment\b/iu,
  /\bcontent bundle\b/iu,
  /\bcrawler\b/iu,
  /\bprefetch\b/iu,
  /\bsigned in\b/iu,
  /\bone row\b/iu,
  /\bcolumn\b/iu,
  /Naming: /u,
  /src\/fixtures\//u,
  /\bAPI is not reachable\b/u,
  /\bcontent bug\b/iu,
  /\bcomputed (?:while|live|at runtime)\b/iu,
  /\bthe control\b/iu,
  /\bcallouts\b/u,
  /\bcross-references?\b/iu,
];

/**
 * The table's files name sockets in imports, comments and console lines. A whole-file scan would
 * fail on those, and on the `column` binding in `LiveTable.tsx`, so only reader sentences are read.
 */
const TABLE_FILES: readonly string[] = [
  'app/play/LiveTable.tsx',
  'lib/use-live-table.ts',
  'lib/coach-body.ts',
  'components/TableStage.tsx',
];

/** Shapes the first sweep missed because none of the table's files were on its list. */
const TABLE_LANGUAGE: readonly RegExp[] = [
  /\bserver-side\b/iu,
  /\bredacted\b/iu,
  /\bsocket\b/iu,
  /\bprotocol\b/iu,
  /\bon the wire\b/iu,
  /\bwidening delay\b/iu,
];

const TABLE_SHAPES: readonly RegExp[] = [...DEVELOPER_LANGUAGE, ...TABLE_LANGUAGE];

/** Sentences the table used to show. The sweep is decoration if it no longer catches them. */
const FORMER_TABLE_SENTENCES: readonly string[] = [
  'Live. Everything on this screen is the server’s own view of the table, redacted for you.',
  'The connection dropped. Reconnecting with a widening delay — the table is held server-side.',
  'The server does not speak protocol version 3, which is the version this page was built against.',
  'You are not signed in',
  'This page could not put the decision on the wire, so it never reached the table.',
  'This page refused to exceed the rate limit the protocol sets for one socket.',
];

function withoutComments(source: string): string {
  return source
    .replace(/\{\/\*[\s\S]*?\*\/\}/gu, '')
    .replace(/\/\*[\s\S]*?\*\//gu, '')
    .replace(/^\s*\/\/.*$/gmu, '')
    .replace(/\s\/\/ .*$/gmu, '');
}

/** Console lines name the transport. They are not copy, so they must not be what the sweep reads. */
function stripConsoleCalls(source: string): string {
  const call = /\bconsole\.(?:warn|error|log|info|debug)\s*\(/gu;
  let result = '';
  let last = 0;
  for (const match of source.matchAll(call)) {
    const start = match.index;
    result += source.slice(last, start);
    let index = start + match[0].length;
    let depth = 1;
    while (index < source.length && depth > 0) {
      const char = source[index];
      if (char === '(') depth += 1;
      else if (char === ')') depth -= 1;
      else if (char === "'" || char === '"' || char === '`') {
        index += 1;
        while (index < source.length) {
          if (source[index] === '\\') {
            index += 2;
            continue;
          }
          if (source[index] === char) break;
          index += 1;
        }
      }
      index += 1;
    }
    last = index;
  }
  return result + source.slice(last);
}

function quotedProse(source: string): string[] {
  const pieces: string[] = [];
  const literal = /'(?:\\.|[^'\n])*'|"(?:\\.|[^"\n])*"|`(?:[^`\\]|\\.)*`/gu;
  for (const match of source.matchAll(literal)) {
    const body = match[0].slice(1, -1).replace(/\$\{[^}]*\}/gu, ' ');
    if (!/\s/u.test(body) || !/[A-Za-z]{3}/u.test(body)) continue;
    pieces.push(body);
  }
  return pieces;
}

/** The copy budget's extractor reads every JSX text node, whatever punctuation it holds. */
function readerCopyOf(raw: string, file: string): string {
  const source = stripConsoleCalls(withoutComments(raw));
  return [...quotedProse(source), ...extractReaderChunks(raw, file)].join('\n');
}

function readerCopy(file: string): string {
  return readerCopyOf(readFileSync(join(SRC, file), 'utf8'), file);
}

/** What a reader is told when the socket closes, including the codes the browser generates. */
function closeCopy(): string {
  const codes = [...Object.values(WS_CLOSE), 1001, 1006, 1011, 4999];
  const lines: string[] = [];
  for (const code of codes) {
    for (const wasClean of [true, false]) {
      const meaning = describeClose(code, wasClean);
      lines.push(meaning.title, meaning.detail);
    }
  }
  return lines.join('\n');
}

function offender(copy: string, shape: RegExp): string | null {
  const found = shape.exec(copy);
  if (found === null) return null;
  return found.input.slice(Math.max(0, found.index - 50), found.index + 60).replace(/\s+/gu, ' ');
}

describe('learner-facing copy carries no developer language', () => {
  it('reads every file in the list, so this cannot pass by reading nothing', () => {
    for (const file of FILES) {
      assert.ok(withoutComments(readFileSync(join(SRC, file), 'utf8')).length > 500, `${file} is empty`);
    }
  });

  for (const file of FILES) {
    it(file, () => {
      const copy = withoutComments(readFileSync(join(SRC, file), 'utf8'));
      for (const shape of DEVELOPER_LANGUAGE) {
        const found = offender(copy, shape);
        assert.equal(
          found,
          null,
          `${file} shows a learner "${found}". ` +
            'Say what it means for them, and put the implementation reason in a comment beside it.',
        );
      }
    });
  }
});

describe('table copy a learner reads names no transport', () => {
  it('reads every table file, so this cannot pass by extracting nothing', () => {
    for (const file of TABLE_FILES) {
      assert.ok(readerCopy(file).length > 80, `${file} yielded no reader sentences`);
    }
    assert.ok(closeCopy().length > 80, 'describeClose yielded no reader sentences');
  });

  it('still catches the sentences this sweep was added for', () => {
    for (const sentence of FORMER_TABLE_SENTENCES) {
      const hit = TABLE_SHAPES.some((shape) => shape.test(sentence));
      assert.equal(hit, true, `no longer catches: ${sentence}`);
    }
  });

  it('NEGATIVE CONTROL — reads JSX text that holds brackets, a semicolon or an equals sign', () => {
    const view = 'export function View() { return <p>The socket (it reconnects; delay = 2s) closed.</p>; }';
    const copy = readerCopyOf(view, 'probe.tsx');
    console.log(`NEGATIVE CONTROL bracketed JSX text: ${JSON.stringify(copy)}`);
    assert.match(offender(copy, /\bsocket\b/iu) ?? '', /The socket \(it reconnects; delay = 2s\) closed/u);
  });

  for (const file of TABLE_FILES) {
    it(file, () => {
      const copy = readerCopy(file);
      for (const shape of TABLE_SHAPES) {
        const found = offender(copy, shape);
        assert.equal(found, null, `${file} shows a learner "${found}". Say what it means for them.`);
      }
    });
  }

  it('lib/table-socket.ts', () => {
    const copy = closeCopy();
    for (const shape of TABLE_SHAPES) {
      const found = offender(copy, shape);
      assert.equal(found, null, `a close message shows a learner "${found}". Say what it means for them.`);
    }
  });
});

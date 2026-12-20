/**
 * The copy ratchet. A ceiling may sit the slack above the measured text.
 * Each control mutates a copy or a fixed unit, so the repository files stay at the real ceilings.
 */

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  budgetProblems,
  ceilingsToLower,
  formatTotals,
  longSlack,
  parseBudgets,
  parseRaises,
  raisedCeilings,
  raiseProblems,
  wordSlack,
} from './budget.mjs';
import { collectUnits, EXCLUDED_FILE_NAMES } from './collect.mjs';
import { extractReaderChunks, NON_READER_ATTRIBUTES, READER_ATTRIBUTES } from './extract.mjs';
import { mergeBaseBudgets } from './history.mjs';
import { joinReaderChunks, measureText } from './measure.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const BUDGETS = join(HERE, 'budgets.tsv');
const RAISES = join(HERE, 'raises.tsv');
const HOLE = '$' + '{';

function words(count) {
  return Array.from({ length: count }, () => 'alpha').join(' ');
}

function prose(source) {
  return extractReaderChunks(source, 'probe.tsx');
}

function proseWords(source) {
  return measureText(joinReaderChunks(prose(source))).words;
}

function view(body) {
  return `export function View(){ return ${body}; }`;
}

describe('measureText', () => {
  it('counts words, sentences, and a sentence of 26 words but not 25', () => {
    const measured = measureText(`Hello world. ${words(25)}. ${words(26)}.`);
    assert.equal(measured.words, 2 + 25 + 26);
    assert.equal(measured.sentences, 3);
    assert.equal(measured.longSentences, 1);
    assert.equal(measured.longestSentence, `${words(26)}.`);
    assert.equal(measureText('').words, 0);
    assert.equal(measureText('— —').words, 0);
    assert.equal(measureText('Call for 25.').words, 3);
  });

  it('keeps the static words of an interpolation and ignores a comment', () => {
    const hole = '$' + '{count}';
    const source = [
      `const label = \`You need ${hole} chips to call.\`;`,
      'const path = "app/learn";',
      '// Uses large sizes when it wants you to make a decision for real money.',
      'export function View() { return <p>Fold now.</p>; }',
    ].join('\n');
    const chunks = extractReaderChunks(source);
    const measured = measureText(joinReaderChunks(chunks));
    assert.match(joinReaderChunks(chunks), /You need chips to call/);
    assert.equal(measured.words, 7);
    assert.doesNotMatch(joinReaderChunks(chunks), /real money/);
    assert.match(joinReaderChunks(chunks), /Fold now/);
    const kept = extractReaderChunks(
      "export function View() { return <p>The lesson's body is here. The next sentence stays.</p>; }",
    );
    assert.deepEqual(kept, ["The lesson's body is here. The next sentence stays."]);
    const afterRegex = extractReaderChunks(
      "if (/[\"']/.test(text)) problems.push('has a second sentence');\n" +
        "const tip = 'Equity is how often you win.';",
    );
    assert.deepEqual(afterRegex, ['has a second sentence', 'Equity is how often you win.']);
  });
});

describe('reader-visible page prose', () => {
  it('counts a semicolon, brackets, an equals sign and an entity', () => {
    assert.equal(proseWords(view('<p>Call now; the price is wrong.</p>')), 6);
    assert.equal(proseWords(view('<p>Fold (now) if the price is wrong.</p>')), 7);
    assert.equal(proseWords(view('<p>The price is 2 = 2, so fold.</p>')), 7);
    assert.deepEqual(prose(view('<p>Call &amp; raise.</p>')), ['Call & raise.']);
  });

  it('counts text after an expression, a self-closing tag and an arrow function', () => {
    const afterExpr = view('(() => { const count = 2; return <p>{count} chips remain.</p>; })()');
    // The expression is not prose. The words after it are.
    assert.match(joinReaderChunks(prose(afterExpr)), /chips remain/);
    assert.equal(proseWords(afterExpr), 2);
    assert.deepEqual(prose(view('<p><Icon size={16} /> Fold now.</p>')), ['Fold now.']);
    const arrow = view('<button onClick={() => { doThing(); }}>Fold now.</button>');
    assert.deepEqual(prose(arrow), ['Fold now.']);
  });

  it('joins a sentence split by an inline tag or by + before it counts sentences', () => {
    const strong = view('<p>Fold <strong>now</strong> if the price is wrong.</p>');
    assert.equal(prose(strong).length, 1);
    assert.equal(measureText(joinReaderChunks(prose(strong))).sentences, 1);
    const plus = view("<p>{'Fold now' + ' if the price is wrong.'}</p>");
    assert.equal(prose(plus).length, 1);
    assert.equal(measureText(joinReaderChunks(prose(plus))).sentences, 1);
    assert.match(prose(plus)[0] ?? '', /Fold now if the price is wrong/);
  });

  it('counts an aria-label', () => {
    const chunks = prose(view('<button aria-label="Fold this hand">Fold</button>'));
    assert.ok(chunks.includes('Fold this hand'), chunks.join(' | '));
    assert.equal(measureText(joinReaderChunks(chunks)).words, 4);
  });

  it('does not count a className, a directive, an Error or a type union', () => {
    const source = [
      "'use client';",
      "type Mode = 'play money table' | 'watch the table';",
      'export function View(){',
      '  if (missing) throw new Error("The deal failed for real money.");',
      '  return <p className="one two three four five six">Fold.</p>;',
      '}',
    ].join('\n');
    const chunks = prose(source);
    const text = joinReaderChunks(chunks);
    assert.deepEqual(chunks, ['Fold.']);
    assert.doesNotMatch(text, /use client|play money|real money|one two three/);
    console.log(`NEGATIVE CONTROL uncounted page text: ${JSON.stringify(chunks)}`);
  });
});

describe('prose outside JSX text', () => {
  const sentence = 'Seven plain words a reader will meet';
  const shapes = [
    ['a prop on a component', `<Notice note="${sentence}." />`],
    ['a template hole', `<p>{\`${HOLE}won ? '${sentence}.' : 'x'}\`}</p>`],
    ['a handler', `<button onClick={() => setError('${sentence}.')}>Go</button>`],
    ['aria-valuetext', `<input aria-valuetext="${sentence}." />`],
    ['a placeholder', `<input placeholder="${sentence}." />`],
    ['an alt', `<img alt="${sentence}." src="/a.png" />`],
  ];
  for (const [name, jsx] of shapes) {
    it(`NEGATIVE CONTROL — counts ${name}`, () => {
      const chunks = prose(view(jsx));
      console.log(`NEGATIVE CONTROL ${name}: ${JSON.stringify(chunks)}`);
      assert.ok(chunks.includes(`${sentence}.`), chunks.join(' | '));
    });
  }

  const nested = [
    ['a fragment passed as a prop', `<div><Card intro={<>${sentence}.</>} /></div>`],
    ['an inline tag returned by a callback', `<p>{rows.map((r) => <span key={r}>${sentence}.</span>)}</p>`],
  ];
  for (const [name, jsx] of nested) {
    it(`NEGATIVE CONTROL — counts ${name}`, () => {
      const chunks = prose(view(jsx));
      console.log(`NEGATIVE CONTROL ${name}: ${JSON.stringify(chunks)}`);
      assert.deepEqual(chunks, [`${sentence}.`]);
    });
  }

  it('NEGATIVE CONTROL — a non-reader attribute excludes only the value it reads', () => {
    const fields = `const F = { id: 'pot', hint: '${sentence}.' };\n`;
    const boolean = `const R = a ? { name: '${sentence}!' } : null;\n`;
    const chunks = prose(
      `${fields}${boolean}${view('<Field id={F.id} hint={F.hint} aria-disabled={R === null} />')}`,
    );
    console.log(`NEGATIVE CONTROL resolved exclusion: ${JSON.stringify(chunks)}`);
    assert.deepEqual(chunks, [`${sentence}.`, `${sentence}!`]);
  });

  it('does not count the value of any attribute in NON_READER_ATTRIBUTES, or of data-*', () => {
    const names = [...NON_READER_ATTRIBUTES, 'data-state'];
    assert.ok(names.length > 50, 'read no attribute list; a sweep of nothing is not a pass');
    for (const name of names) {
      const chunks = prose(view(`<p ${name}="two words">x</p>`)).filter((chunk) => chunk !== 'x');
      assert.deepEqual(chunks, [], name);
    }
  });

  it('NEGATIVE CONTROL — counts a one-word placeholder and alt, which the prose rule would not', () => {
    const chunks = prose(view('<p><input placeholder="search" /><img alt="logo" src="/a.png" /></p>'));
    console.log(`NEGATIVE CONTROL one-word attributes: ${JSON.stringify(chunks)}`);
    assert.deepEqual(chunks, ['search', 'logo']);
  });

  it('NEGATIVE CONTROL — counts a one-word value of every attribute in READER_ATTRIBUTES', () => {
    // Named here, not read from the set, so an attribute dropped from it fails.
    const names = ['alt', 'aria-description', 'aria-label', 'aria-placeholder'];
    names.push('aria-roledescription', 'aria-valuetext', 'placeholder', 'title');
    assert.deepEqual(
      [...READER_ATTRIBUTES].sort(),
      names,
      'the attribute list these controls were written for',
    );
    for (const name of names) {
      assert.deepEqual(prose(view(`<p ${name}="search">x</p>`)).sort(), ['search', 'x'], name);
    }
  });

  it('NEGATIVE CONTROL — counts a constant referenced by a prop, and once', () => {
    const source = `const COPY = { a: '${sentence}.', b: 'Fold' };\n${view('<X tone={COPY.a} />')}`;
    const chunks = prose(source);
    console.log(`NEGATIVE CONTROL constant prop: ${JSON.stringify(chunks)}`);
    assert.deepEqual(chunks, [`${sentence}.`]);
  });

  it('counts a single word only where it reaches JSX or a reader attribute', () => {
    const source = `const LABEL = 'Fold';\n${view('<button aria-label="close">{LABEL}</button>')}`;
    assert.deepEqual(prose(source), ['Fold', 'close']);
    assert.deepEqual(prose("const LABELS = { fold: 'Fold' };"), []);
  });

  it('decodes every entity and refuses an unknown one', () => {
    assert.deepEqual(prose(view('<p>A&middot;B &hearts; &#8217; &#x2019; &sigmaf; &Omega;</p>')), [
      'A·B ♥ ’ ’ ς Ω',
    ]);
    assert.equal(proseWords(view('<p>Fold &middot; now</p>')), 2);
    assert.throws(() => prose(view('<p>Fold &bogus; now</p>')), /unknown entity &bogus;/);
  });

  it('NEGATIVE CONTROL — a <br /> separates two words', () => {
    const chunks = prose(view('<p>Fold now<br />wait</p>'));
    console.log(`NEGATIVE CONTROL br: ${JSON.stringify(chunks)}`);
    assert.equal(measureText(joinReaderChunks(chunks)).words, 3);
  });

  const excluded = [
    ['an import specifier', "import x from 'some module path';"],
    ['an export specifier', "export { x } from 'some module path';"],
    ['a directive', "'use client';\n'use strict';"],
    ['a className', view('<p className="prl-a prl-b">x</p>')],
    ['a className held in a constant', `const CLS = 'prl-a prl-b';\n${view('<p className={CLS}>x</p>')}`],
    ['an id', view('<p id="two words">x</p>')],
    ['an href', view('<a href="/learn two">x</a>')],
    ['a style', view("<p style={{ fontFamily: 'Inter, sans serif' }}>x</p>")],
    ['a data attribute', view('<p data-state="two words">x</p>')],
    ['aria-controls', view('<p aria-controls="one two">x</p>')],
    ['aria-describedby', view('<p aria-describedby="one two">x</p>')],
    ['a meta content', view('<meta name="viewport" content="width=device-width, initial-scale=1" />')],
    ['a thrown Error', "throw new Error('The deal failed for good');"],
    ['a console call', "console.warn('The deal failed for good');"],
    ['an assert call', "assert.ok(x, 'The deal failed for good');"],
    ['a type position', "type Mode = 'play money table' | 'watch the table';"],
    ['an object key', "const map = { 'two words': 1 };"],
    ['an element-access key', "const v = map['two words'];"],
    ['a comparison', "if (mode === 'two words') go();"],
    ['a case clause', "switch (mode) { case 'two words': go(); }"],
    ['a querySelector argument', "document.querySelector('main button');"],
    ['a matchMedia argument', "matchMedia('(hover: hover)');"],
    ['an import() argument', "const m = await import('some module path');"],
    ['a fetch argument', "fetch('two words');"],
    ['an addEventListener argument', "window.addEventListener('two words', go);"],
    ['a setAttribute name', "el.setAttribute('two words', value);"],
    ['an in operand', "if ('two words' in map) go();"],
    ['a CSS selector', "const sel = '.prl-sizer button';"],
    ['a CSS selector with a pseudo-class', "const sel = '.prl-bar__actions button:not(:disabled)';"],
    ['a CSS value', `const inset = \`${HOLE}a}px 0px ${HOLE}b}px 0px\`;`],
    ['a URL', "const url = 'https://example.org/a?b=c';"],
    ['a path', "const path = '/lab/spots/edit?id=';"],
    ['SVG path data', "const d = 'M0 0 L10 10 Z';"],
  ];
  for (const [name, source] of excluded) {
    it(`does not count ${name}`, () => {
      const chunks = prose(source).filter((chunk) => chunk !== 'x');
      assert.deepEqual(chunks, [], `${name}: ${chunks.join(' | ')}`);
    });
  }

  it('counts the value given to setAttribute', () => {
    assert.deepEqual(prose("el.setAttribute('aria-label', 'Fold this hand now');"), ['Fold this hand now']);
  });

  it('NEGATIVE CONTROL — the selector, path and value rules leave prose alone', () => {
    const kept = [
      'report.street is not a string',
      'pnpm run test:exhaustive',
      'Fold now.',
      'Call 25 to win 75',
    ];
    for (const text of kept) {
      assert.deepEqual(prose(`const t = '${text}';`), [text], text);
    }
    console.log(`NEGATIVE CONTROL kept prose: ${JSON.stringify(kept)}`);
  });

  it('leaves no temporary directory and nothing on stderr', () => {
    const before = readdirSync(tmpdir()).filter((name) => name.startsWith('prl-copy-budget-')).length;
    const run = spawnSync(process.execPath, [join(HERE, 'main.mjs')], { cwd: REPO, encoding: 'utf8' });
    const left = readdirSync(tmpdir()).filter((name) => name.startsWith('prl-copy-budget-')).length;
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stderr, '');
    assert.equal(left, before);
  });
});

describe('copy budgets', () => {
  const units = collectUnits();
  const entries = parseBudgets(readFileSync(BUDGETS, 'utf8'));
  const raises = parseRaises(readFileSync(RAISES, 'utf8'));

  it('measures a non-empty set and every unit meets its ceiling', () => {
    const count = (prefix) => units.filter((unit) => unit.id.startsWith(prefix)).length;
    assert.ok(count('lesson/') >= 17, `lessons ${count('lesson/')}`);
    assert.ok(count('quiz/') >= 17, `quizzes ${count('quiz/')}`);
    assert.ok(count('glossary/') >= 102, `glossary ${count('glossary/')}`);
    assert.ok(count('scenario/') >= 36, `scenarios ${count('scenario/')}`);
    assert.ok(count('scenario-bundled/') >= 6, `bundled ${count('scenario-bundled/')}`);
    assert.ok(count('profile/') >= 12, `profiles ${count('profile/')}`);
    assert.ok(count('trait/') >= 16, `traits ${count('trait/')}`);
    assert.ok(count('setting/') >= 3, `settings ${count('setting/')}`);
    assert.ok(count('disclaimer/') >= 3, `disclaimers ${count('disclaimer/')}`);
    assert.ok(count('page/') >= 149, `pages ${count('page/')}`);
    assert.ok(EXCLUDED_FILE_NAMES.size >= 3);
    for (const name of ['commentary.ts', 'coach-views.json', 'legal-config.ts', '/terms/', '/privacy/']) {
      assert.equal(
        units.some((unit) => unit.id.includes(name)),
        false,
        name,
      );
    }
    const problems = [...budgetProblems(units, entries), ...raiseProblems(entries, raises)];
    assert.deepEqual(problems, [], problems.join('\n'));
    console.log(formatTotals(units));
  });

  it('pins prose that only a prop carries', () => {
    const pins = [
      ['page/apps/web/src/components/LiveCalculation.tsx', /listed rather than summarised/],
      ['page/apps/web/src/components/SpotEditor.tsx', /Hands like QQ\+/],
    ];
    for (const [id, pattern] of pins) {
      const unit = units.find((item) => item.id === id);
      assert.ok(unit, id);
      assert.match(unit.text, pattern, id);
    }
  });

  const growth = [
    ['a prop', (text) => `<Notice note="${text}" />`],
    ['a template hole', (text) => `<p>{\`${HOLE}won ? '${text}' : ''}\`}</p>`],
    ['a handler', (text) => `<button onClick={() => setError('${text}')} />`],
    ['aria-valuetext', (text) => `<input aria-valuetext="${text}" />`],
  ];
  for (const [name, shape] of growth) {
    it(`NEGATIVE CONTROL — 30 words in ${name} on the lab page exceed the ceiling`, () => {
      const id = 'page/apps/web/src/app/lab/[scenarioId]/page.tsx';
      assertPageGrowth(
        units,
        entries,
        id,
        30,
        (text) => `export function BudgetProbe(){ return ${shape(text)}; }`,
      );
    });
  }

  it('NEGATIVE CONTROL — 30 words in a constant read by a prop exceed the LiveCalculation ceiling', () => {
    const id = 'page/apps/web/src/components/LiveCalculation.tsx';
    const probe = 'export function BudgetProbe(){ return <X note={PROBE.note} />; }';
    assertPageGrowth(units, entries, id, 30, (text) => `const PROBE = { note: '${text}' };\n${probe}`);
  });

  it('NEGATIVE CONTROL — a scenario seat label is part of the measured text', () => {
    const unit = units.find((item) => item.id === 'scenario/fl-same-cards-under-the-gun');
    assert.ok(unit, 'scenario/fl-same-cards-under-the-gun');
    assert.match(unit.text, /\bHJ\b/);
    console.log('NEGATIVE CONTROL seat label: scenario/fl-same-cards-under-the-gun contains HJ');
  });

  it('NEGATIVE CONTROL — 200 words on the lab page exceed the ceiling', () => {
    const id = 'page/apps/web/src/app/lab/[scenarioId]/page.tsx';
    assertPageGrowth(units, entries, id, 200);
  });

  it('NEGATIVE CONTROL — 300 words on the learn page exceed the ceiling', () => {
    const id = 'page/apps/web/src/app/learn/page.tsx';
    assertPageGrowth(units, entries, id, 300);
  });

  it('word slack is the larger of 5 and 5%, and long-sentence slack is 1', () => {
    assert.equal(wordSlack(0), 5);
    assert.equal(wordSlack(100), 5);
    assert.equal(wordSlack(101), 6);
    assert.equal(wordSlack(1000), 50);
    assert.equal(longSlack(0), 1);
    assert.equal(longSlack(40), 1);
    assert.equal(longSlack(100), 1);
  });

  it('NEGATIVE CONTROL — a word ceiling 6 above 10 is past the slack of 5', () => {
    const problems = budgetProblems(probe(10, 0), budget(16, 0));
    const line = problems.find((problem) => problem.includes('word ceiling'));
    console.log(`NEGATIVE CONTROL loose ceiling: ${line ?? problems.join(' | ')}`);
    assert.equal(line, 'page/probe: word ceiling 16 is 6 above 10, past the slack of 5');
  });

  it('NEGATIVE CONTROL — a word ceiling 11 above 200 is past the slack of 10', () => {
    const problems = budgetProblems(probe(200, 0), budget(211, 0));
    const line = problems.find((problem) => problem.includes('word ceiling'));
    console.log(`NEGATIVE CONTROL percentage ceiling: ${line ?? problems.join(' | ')}`);
    assert.equal(line, 'page/probe: word ceiling 211 is 11 above 200, past the slack of 10');
  });

  it('NEGATIVE CONTROL — a long-sentence ceiling 2 above 40 is past the slack of 1', () => {
    const problems = budgetProblems(probe(40, 40), budget(40, 42));
    const line = problems.find((problem) => problem.includes('long-sentence ceiling'));
    console.log(`NEGATIVE CONTROL stale long ceiling: ${line ?? problems.join(' | ')}`);
    assert.equal(line, 'page/probe: long-sentence ceiling 42 is 2 above 40, past the slack of 1');
  });

  it('NEGATIVE CONTROL — a duplicate budget entry is refused', () => {
    const problems = budgetProblems(probe(10, 0), [...budget(10, 0), ...budget(10, 0)]);
    const line = problems.find((problem) => problem.includes('duplicate'));
    console.log(`NEGATIVE CONTROL duplicate entry: ${line ?? problems.join(' | ')}`);
    assert.equal(line, 'page/probe: duplicate budget entry');
  });

  it('NEGATIVE CONTROL — one long sentence over the ceiling is refused', () => {
    const problems = budgetProblems(probe(40, 3), budget(40, 2));
    const line = problems.find((problem) => problem.includes('sentences over 25 words exceeds'));
    console.log(`NEGATIVE CONTROL long sentence over: ${line ?? problems.join(' | ')}`);
    assert.equal(line, 'page/probe: 3 sentences over 25 words exceeds ceiling 2');
  });

  it('NEGATIVE CONTROL — one word over the ceiling is refused', () => {
    const problems = budgetProblems(probe(40, 0), budget(39, 0));
    const line = problems.find((problem) => problem.includes('words exceeds'));
    console.log(`NEGATIVE CONTROL one word over: ${line ?? problems.join(' | ')}`);
    assert.equal(line, 'page/probe: 40 words exceeds ceiling 39');
  });

  it('NEGATIVE CONTROL — a missing budget entry is refused', () => {
    const problems = budgetProblems(probe(10, 0), []);
    const line = problems.find((problem) => problem === 'page/probe: no budget entry');
    console.log(`NEGATIVE CONTROL missing entry: ${line ?? problems.join(' | ')}`);
    assert.equal(line, 'page/probe: no budget entry');
  });

  it('NEGATIVE CONTROL — an entry for a unit that is gone is refused', () => {
    const problems = budgetProblems(probe(10, 0), [
      ...budget(10, 0),
      { id: 'page/gone', words: 1, longSentences: 0 },
    ]);
    const line = problems.find((problem) => problem.includes('does not exist'));
    console.log(`NEGATIVE CONTROL orphan entry: ${line ?? problems.join(' | ')}`);
    assert.ok(line);
  });

  it('refuses a budgets file that names nothing', () => {
    let thrown = null;
    try {
      parseBudgets('# only a comment\n\n');
    } catch (error) {
      thrown = error;
    }
    const message = thrown instanceof Error ? thrown.message : String(thrown);
    console.log(`NEGATIVE CONTROL empty budgets: ${message}`);
    assert.match(message, /no entries/);
  });

  it('lowers a ceiling, adds a unit and drops a deleted one, and names each', () => {
    const measured = [
      { id: 'page/a', words: 10, longSentences: 0 },
      { id: 'page/b', words: 4, longSentences: 1 },
    ];
    const stored = [
      { id: 'page/a', words: 12, longSentences: 1 },
      { id: 'page/gone', words: 3, longSentences: 0 },
    ];
    const result = ceilingsToLower(measured, stored);
    assert.deepEqual(result.over, []);
    assert.deepEqual(result.entries, [
      { id: 'page/a', words: 10, longSentences: 0 },
      { id: 'page/b', words: 4, longSentences: 1 },
    ]);
    assert.deepEqual(result.added, ['page/b\t4\t1']);
    assert.deepEqual(result.lowered, ['page/a\t12\t1 -> 10\t0']);
    assert.deepEqual(result.removed, ['page/gone\t3\t0']);
  });

  it('NEGATIVE CONTROL — --lower refuses a unit above its ceiling', () => {
    const result = ceilingsToLower(probe(11, 2), budget(10, 1));
    assert.equal(result.entries, null);
    assert.match(
      result.over[0] ?? '',
      /page\/probe: 11 words \(ceiling 10\), 2 long sentences \(ceiling 1\)/,
    );
    console.log(`NEGATIVE CONTROL lower refuses: ${result.over.join(' | ')}`);
  });

  it('NEGATIVE CONTROL — --lower refuses to re-add a deleted line above its merge-base ceiling', () => {
    const result = ceilingsToLower(probe(150, 0), [], [], budget(139, 0));
    console.log(`NEGATIVE CONTROL deleted line: ${result.over.join(' | ')}`);
    assert.equal(result.entries, null);
    assert.equal(
      result.over[0],
      'page/probe: no line, and the merge base held it to 139/0; it measures 150/0',
    );
    assert.deepEqual(ceilingsToLower(probe(130, 0), [], [], budget(139, 0)).added, ['page/probe\t130\t0']);
  });

  it('--lower keeps a raise line that equals the ceiling and removes one once the ceiling falls', () => {
    const raise = {
      id: 'page/probe',
      words: 40,
      longSentences: 0,
      reason: 'three new term tips for the Coach',
    };
    const kept = ceilingsToLower(probe(40, 0), budget(40, 0), [raise]);
    assert.deepEqual(kept.raises, [raise]);
    assert.deepEqual(kept.droppedRaises, []);
    const fallen = ceilingsToLower(probe(38, 0), budget(40, 0), [raise]);
    assert.deepEqual(fallen.raises, []);
    assert.deepEqual(fallen.droppedRaises, ['page/probe\t40\t0']);
  });

  it('reads raise lines and refuses a short reason or a missing field', () => {
    assert.deepEqual(parseRaises('# c\npage/a\t12\t0\tthree new term tips for the Coach\n'), [
      { id: 'page/a', words: 12, longSentences: 0, reason: 'three new term tips for the Coach' },
    ]);
    assert.throws(() => parseRaises('page/a\t12\t0\ttoo short\n'), /at least 20 characters/);
    assert.throws(() => parseRaises('page/a\t12\t0\n'), /4 tab-separated fields/);
    assert.throws(() => parseRaises('page/a\ttwelve\t0\tthree new term tips for the Coach\n'), /integers/);
  });

  it('NEGATIVE CONTROL — a stale, orphan or duplicate raise line is refused', () => {
    const reason = 'three new term tips for the Coach';
    const stale = raiseProblems(budget(38, 0), [{ id: 'page/probe', words: 40, longSentences: 0, reason }]);
    console.log(`NEGATIVE CONTROL stale raise: ${stale.join(' | ')}`);
    assert.deepEqual(stale, ['page/probe: raise line says 40/0 but the ceiling is 38/0']);
    const orphan = raiseProblems([], [{ id: 'page/gone', words: 1, longSentences: 0, reason }]);
    assert.deepEqual(orphan, ['page/gone: raise line names a unit with no budget line']);
    const line = { id: 'page/probe', words: 38, longSentences: 0, reason };
    assert.deepEqual(raiseProblems(budget(38, 0), [line, line]), ['page/probe: duplicate raise line']);
  });

  it('names a ceiling that rose and ignores a new unit', () => {
    const previous = [{ id: 'page/a', words: 10, longSentences: 1 }];
    const current = [
      { id: 'page/a', words: 11, longSentences: 1 },
      { id: 'page/new', words: 5, longSentences: 0 },
    ];
    assert.deepEqual(raisedCeilings(previous, current), [
      'page/a: ceiling rose from 10/1 to 11/1 with no matching line in raises.tsv',
    ]);
    assert.deepEqual(raisedCeilings(previous, [{ id: 'page/a', words: 10, longSentences: 1 }]), []);
    assert.deepEqual(raisedCeilings(previous, [{ id: 'page/a', words: 9, longSentences: 2 }]), [
      'page/a: ceiling rose from 10/1 to 9/2 with no matching line in raises.tsv',
    ]);
  });

  it('accepts a rise only with a raise line that equals the new ceiling', () => {
    const previous = [{ id: 'page/a', words: 10, longSentences: 1 }];
    const current = [{ id: 'page/a', words: 14, longSentences: 1 }];
    const reason = 'three new term tips for the Coach';
    assert.deepEqual(
      raisedCeilings(previous, current, [{ id: 'page/a', words: 14, longSentences: 1, reason }]),
      [],
    );
    const wrong = raisedCeilings(previous, current, [{ id: 'page/a', words: 13, longSentences: 1, reason }]);
    console.log(`NEGATIVE CONTROL unmatched raise: ${wrong.join(' | ')}`);
    assert.equal(wrong.length, 1);
  });

  it('fails when an existing ceiling rose against the merge base', (t) => {
    const history = mergeBaseBudgets();
    if (history.skip !== undefined) {
      t.skip(`copy-budget ceiling history: ${history.skip}`);
      return;
    }
    const raised = raisedCeilings(history.entries, entries, raises);
    assert.deepEqual(raised, [], raised.join('\n'));
  });
});

describe('merge-base history', () => {
  const dir = mkdtempSync(join(tmpdir(), 'prl-copy-history-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=probe',
        '-c',
        'user.email=probe@example.invalid',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    ).trim();
  const commit = (path, text) => {
    writeFileSync(join(dir, 'file'), String(Math.random()));
    if (path !== null) {
      mkdirSync(join(dir, 'scripts/copy-budget'), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    git('add', '-A');
    git('commit', '-q', '-m', 'probe', '--no-verify');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  const empty = commit(null, '');
  const broken = commit('scripts/copy-budget/budgets.tsv', 'page/a\tnot a number\n');
  const good = commit('scripts/copy-budget/budgets.tsv', 'page/a\t10\t0\n');
  commit('scripts/copy-budget/budgets.tsv', 'page/a\t11\t0\n');

  const at = (sha) => {
    git('update-ref', 'refs/remotes/origin/main', sha);
    return mergeBaseBudgets(dir);
  };

  it('NEGATIVE CONTROL — HEAD as the merge base is a skip that says so', () => {
    const result = at(git('rev-parse', 'HEAD'));
    console.log(`NEGATIVE CONTROL push to main: ${result.skip}`);
    assert.match(result.skip ?? '', /is the merge base with origin\/main/);
  });

  it('names a merge base without the file, and one whose file does not parse', () => {
    assert.match(at(empty).skip ?? '', /^merge base [0-9a-f]{12} has no scripts\/copy-budget\/budgets.tsv/);
    assert.match(at(broken).skip ?? '', /does not parse \(budgets.tsv:1: expected 3 tab-separated fields\)/);
  });

  it('NEGATIVE CONTROL — a rise since a readable merge base is named', () => {
    const result = at(good);
    assert.deepEqual(result.entries, [{ id: 'page/a', words: 10, longSentences: 0 }]);
    const raised = raisedCeilings(result.entries ?? [], [{ id: 'page/a', words: 11, longSentences: 0 }]);
    console.log(`NEGATIVE CONTROL history rise: ${raised.join(' | ')}`);
    assert.equal(raised.length, 1);
  });

  it('names a missing origin/main', () => {
    git('update-ref', '-d', 'refs/remotes/origin/main');
    assert.match(mergeBaseBudgets(dir).skip ?? '', /^git merge-base HEAD origin\/main failed/);
  });
});

function probe(words, longSentences) {
  return [{ id: 'page/probe', words, longSentences }];
}

function budget(words, longSentences) {
  return [{ id: 'page/probe', words, longSentences }];
}

function assertPageGrowth(
  units,
  entries,
  id,
  extra,
  shape = (text) => `export function BudgetProbe(){ return <p>${text}</p>; }`,
) {
  const file = join(REPO, id.slice('page/'.length));
  const source = readFileSync(file, 'utf8');
  const before = measureText(joinReaderChunks(extractReaderChunks(source, 'page.tsx'))).words;
  const unit = units.find((item) => item.id === id);
  assert.ok(unit, id);
  assert.equal(before, unit.words, `${id} collected words`);
  const afterSource = `${source}\n${shape(`${words(extra)}.`)}\n`;
  const after = measureText(joinReaderChunks(extractReaderChunks(afterSource, 'page.tsx'))).words;
  assert.equal(after - before, extra, `${id} growth`);
  const problems = budgetProblems(
    units.map((item) => (item.id === id ? { ...item, words: after } : item)),
    entries,
  );
  const line = problems.find((problem) => problem.startsWith(`${id}:`) && problem.includes('words exceeds'));
  console.log(`NEGATIVE CONTROL ${id} +${extra}: ${line ?? problems.join(' | ')}`);
  assert.ok(line);
}

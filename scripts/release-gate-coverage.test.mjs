#!/usr/bin/env node
/**
 * Tests for the release-gate coverage guard. Each control breaks one thing in a real workflow,
 * because a parser that finds no jobs would report every gate covered by the empty set.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  ARTEFACT_JOB,
  assertParserSawTheFile,
  coverage,
  gatesInVerify,
  parseWorkflow,
  REPO_ROOT,
  runsGate,
  withAncestors,
} from './release-gate-coverage.mjs';

const PKG = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
const RELEASE = readFileSync(join(REPO_ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
const CI = readFileSync(join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');

describe('the gate list is read, not copied', () => {
  it('finds every gate the verify script names', () => {
    const gates = gatesInVerify(PKG);
    assert.ok(gates.length >= 10, `parsed only ${gates.length} gates out of \`verify\``);
    // Spot-checked so a truncated list cannot pass.
    for (const gate of ['security:audit', 'design:contrast', 'test:ax', 'db:verify']) {
      assert.ok(gates.includes(gate), `\`verify\` runs ${gate} and the parser did not see it`);
    }
    assert.equal(new Set(gates).size, gates.length, 'a gate is listed twice');
  });

  it('NEGATIVE CONTROL — refuses a verify script it cannot read, rather than reporting none', () => {
    // An empty gate list is trivially all covered.
    assert.throws(() => gatesInVerify({ scripts: { verify: 'echo hello' } }), /for gate in/u);
    assert.throws(() => gatesInVerify({ scripts: {} }), /no `verify` script/u);
    assert.throws(() => gatesInVerify({ scripts: { verify: 'for gate in  ; do :; done' } }), /EMPTY/u);
  });
});

describe('the workflow parser reads the job graph', () => {
  it('finds the jobs and their needs in the real release workflow', () => {
    const jobs = parseWorkflow(RELEASE);
    assertParserSawTheFile(jobs, 'release.yml');
    assert.ok(jobs.has(ARTEFACT_JOB), 'no `build` job');
    // Both `needs` spellings are in use, a scalar on `tests` and a flow sequence on `build`.
    assert.deepEqual(jobs.get('tests')?.needs, ['gates']);
    assert.deepEqual(jobs.get(ARTEFACT_JOB)?.needs.sort(), ['browser-gates', 'tests']);
  });

  it('reads all three shapes GitHub accepts for needs', () => {
    const shapes = [
      'jobs:\n  a:\n    runs-on: x\n  b:\n    needs: a\n  c:\n    needs: [a, b]\n  d:\n    needs:\n      - a\n      - c\n',
      'jobs:\n  a:\n    runs-on: x\n  b:\n    needs: "a"\n  c:\n    needs: [ \'a\' , "b" ]\n  d:\n    needs:\n      - a\n      - c\n',
    ];
    for (const text of shapes) {
      const jobs = parseWorkflow(text);
      assert.deepEqual(jobs.get('b')?.needs, ['a']);
      assert.deepEqual(jobs.get('c')?.needs, ['a', 'b']);
      assert.deepEqual(jobs.get('d')?.needs, ['a', 'c']);
      assert.deepEqual([...withAncestors(jobs, 'd')].sort(), ['a', 'b', 'c', 'd']);
    }
  });

  it('does not read a comment as a command (REGRESSION)', () => {
    // Comments in the workflows name gates in prose and must not count as coverage.
    const jobs = parseWorkflow(
      'jobs:\n  a:\n    runs-on: x\n    steps:\n      # run: pnpm run design:contrast\n      - name: nothing\n        run: echo hi\n',
    );
    assert.equal(runsGate(jobs.get('a').body.join('\n'), 'design:contrast'), false);
  });

  it('NEGATIVE CONTROL — a file it cannot parse fails loudly, it does not pass vacuously', () => {
    assert.throws(() => parseWorkflow('name: x\non: push\n'), /no top-level `jobs:`/u);
    assert.throws(() => assertParserSawTheFile(new Map(), 'x.yml'), /parsed 0 job/u);
    assert.throws(
      () => coverage(parseWorkflow('jobs:\n  a:\n    runs-on: x\n'), ['lint']),
      /no `build` job/u,
    );
  });
});

describe('matching a gate name is exact', () => {
  it('NEGATIVE CONTROL — `pnpm run test` does not satisfy `test:a11y` (REGRESSION)', () => {
    // release.yml runs `pnpm run test`, so a prefix match would report every `test:*` gate covered.
    // Production only parses `      - ` steps, so the fragment is one of those.
    const step = (script) => `      - run: ${script}\n`;
    assert.equal(runsGate(step('pnpm run test'), 'test'), true);
    for (const gate of ['test:a11y', 'test:ax', 'test:csp', 'test:exhaustive']) {
      assert.equal(runsGate(step('pnpm run test'), gate), false, `\`pnpm run test\` matched ${gate}`);
    }
    assert.equal(runsGate(step('pnpm run test:a11y -- --with-api'), 'test:a11y'), true);
    assert.equal(runsGate(step('pnpm run test:age-gate'), 'test:age'), false);
  });

  it('`pnpm run verify` in a job covers every gate', () => {
    const jobs = parseWorkflow(
      'jobs:\n  a:\n    runs-on: x\n    steps:\n      - run: pnpm run verify\n  build:\n    needs: a\n    runs-on: x\n',
    );
    const result = coverage(jobs, ['lint', 'test:ax', 'db:verify']);
    assert.deepEqual(result.missing, []);
  });
});

// The README Quick start gate count said 11 while the audit ran 15. This guards that one line only.
describe('the README does not promise a gate count the audit does not run', () => {
  const README = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8');

  function auditGateCount() {
    const source = readFileSync(join(REPO_ROOT, 'scripts', 'supply-chain', 'audit.mjs'), 'utf8');
    const block = /const GATES = \[([\s\S]*?)\n\];/u.exec(source);
    assert.ok(block !== null, 'the GATES array is no longer where this guard looks for it');
    return [...(block[1] ?? '').matchAll(/file:\s*'/gu)].length;
  }

  it('states the count `security:audit` actually runs (REGRESSION)', () => {
    const stated = /pnpm run security:audit\s+#\s*(\d+)\s+supply-chain gates/u.exec(README);
    assert.ok(
      stated !== null,
      'the README Quick start no longer states a supply-chain gate count in the shape this guard ' +
        'reads. If the line was reworded, teach this the new shape; if it was deleted, delete this ' +
        'guard deliberately rather than leaving it matching nothing.',
    );
    const gates = auditGateCount();
    assert.ok(gates >= 10, `parsed ${gates} gates out of audit.mjs; the array is not being read`);
    assert.equal(
      Number(stated[1]),
      gates,
      `README.md says security:audit is ${stated[1]} gates and audit.mjs runs ${gates}`,
    );
  });

  it('NEGATIVE CONTROL — a stale count is caught, and a reworded line is refused not passed', () => {
    const stale = README.replace(/(security:audit\s+#\s*)\d+(\s+supply-chain gates)/u, '$111$2');
    assert.notEqual(stale, README, 'the Quick start line moved; this control is stale');
    const found = /pnpm run security:audit\s+#\s*(\d+)\s+supply-chain gates/u.exec(stale);
    assert.equal(Number(found[1]), 11, 'the control did not actually make the count stale');
    assert.notEqual(Number(found[1]), auditGateCount());

    assert.equal(/pnpm run security:audit\s+#\s*(\d+)\s+supply-chain gates/u.exec('# audit'), null);
  });
});

// The README Stack line is joined here to the exact pins in the package.json files.
describe('the README Stack line names the versions that are pinned', () => {
  const README = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8');
  const pinned = (workspace, name) => {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, workspace, 'package.json'), 'utf8'));
    return pkg.dependencies?.[name] ?? pkg.devDependencies?.[name];
  };
  const STACK = [
    ['Next.js', pinned('apps/web', 'next')],
    ['React', pinned('apps/web', 'react')],
    ['Fastify', pinned('apps/api', 'fastify')],
    ['Biome', pinned('.', '@biomejs/biome')],
    ['TypeScript', pinned('.', 'typescript')],
  ];

  const stackSection = (text) => /^## Stack\n([\s\S]*?)\n---/mu.exec(text)?.[1] ?? null;
  const stated = (section) =>
    STACK.map(([product]) => [
      product,
      new RegExp(`${product} (\\d+\\.\\d+\\.\\d+)`, 'u').exec(section)?.[1],
    ]);

  it('states each pinned version exactly (REGRESSION)', () => {
    const section = stackSection(README);
    assert.ok(
      section !== null,
      'README.md has no "## Stack" section ending at a rule; this guard reads nothing',
    );
    for (const [product, version] of STACK) {
      assert.match(
        String(version),
        /^\d+\.\d+\.\d+$/u,
        `${product} is not pinned exact; the join is to nothing`,
      );
    }
    for (const [index, [product, written]] of stated(section).entries()) {
      assert.equal(
        written,
        STACK[index][1],
        `README.md Stack says ${product} ${written}; pinned is ${STACK[index][1]}`,
      );
    }
  });

  it('NEGATIVE CONTROL — the README as it stood on 2026-11-11 is caught', () => {
    const stale = stackSection(README)?.replace(/Next\.js \d+\.\d+\.\d+/u, 'Next.js 16.3.8');
    assert.ok(stale?.includes('Next.js 16.3.8') === true, 'the control did not make the line stale');
    const written = Object.fromEntries(stated(stale));
    assert.notEqual(written['Next.js'], pinned('apps/web', 'next'));
  });
});

describe('the real pipelines', () => {
  it('release.yml runs every verify gate before an artefact exists', () => {
    const gates = gatesInVerify(PKG);
    const jobs = parseWorkflow(RELEASE);
    assertParserSawTheFile(jobs, 'release.yml');
    const result = coverage(jobs, gates);
    assert.deepEqual(
      result.missing,
      [],
      `release.yml builds an immutable artefact without running: ${result.missing.join(', ')}`,
    );
    assert.ok(result.gating.length >= 3, 'the gating set collapsed; coverage over it means nothing');
  });

  it('NEGATIVE CONTROL — a gate that runs BESIDE build is not counted (REGRESSION)', () => {
    // A gate in a job beside `build` would go red while the artefact was still built and offered for signing.
    const beside = RELEASE.replace('    needs: [tests, browser-gates]', '    needs: [tests]');
    assert.notEqual(beside, RELEASE, 'the `build` job no longer needs both; this control is stale');
    const result = coverage(parseWorkflow(beside), gatesInVerify(PKG));
    assert.ok(
      result.missing.includes('design:contrast') && result.missing.includes('test:ax'),
      `detaching browser-gates from build should uncover the browser gates, got: ${result.missing.join(', ')}`,
    );
  });

  it('NEGATIVE CONTROL — deleting a gate step from the workflow is caught', () => {
    const without = RELEASE.replace('        run: pnpm run security:hygiene', '        run: echo skipped');
    assert.notEqual(without, RELEASE, 'the hygiene step moved; this control is stale');
    assert.deepEqual(coverage(parseWorkflow(without), gatesInVerify(PKG)).missing, ['security:hygiene']);
  });

  it('NEGATIVE CONTROL — adding a fifteenth gate to verify fails until it is wired in', () => {
    const gates = [...gatesInVerify(PKG), 'test:collision'];
    const result = coverage(parseWorkflow(RELEASE), gates);
    assert.deepEqual(result.missing, ['test:collision']);
  });

  it('ci.yml runs every verify gate somewhere (REGRESSION)', () => {
    // Weaker than the release claim, because ci.yml has no single sink job.
    const gates = gatesInVerify(PKG);
    const jobs = parseWorkflow(CI);
    assertParserSawTheFile(jobs, 'ci.yml');
    // One job at a time: a skip on one job must not strike a gate that another job runs.
    const missing = gates.filter(
      (gate) => ![...jobs.values()].some((job) => runsGate(job.body.join('\n'), gate)),
    );
    assert.deepEqual(missing, [], `no job in ci.yml runs: ${missing.join(', ')}`);
  });
});

// A mention is not a run. Each negative control below stays green on the old whole-text search.
describe('a gate counts only where a shell would run it', () => {
  const missing = (text) => coverage(parseWorkflow(text), gatesInVerify(PKG)).missing;
  const DB_VERIFY = '        run: pnpm run db:verify';

  it('NEGATIVE CONTROL — an echo of the command is not a run (REGRESSION)', () => {
    const echoed = RELEASE.replace(DB_VERIFY, "        run: echo 'pnpm run db:verify skipped'");
    assert.notEqual(echoed, RELEASE, 'the db:verify step moved; this control is stale');
    assert.deepEqual(missing(echoed), ['db:verify']);
  });

  it('NEGATIVE CONTROL — a printf of the command is not a run (REGRESSION)', () => {
    const printed = RELEASE.replace(DB_VERIFY, "        run: printf '%s\\n' 'pnpm run db:verify'");
    assert.notEqual(printed, RELEASE, 'the db:verify step moved; this control is stale');
    assert.deepEqual(missing(printed), ['db:verify']);
  });

  it('NEGATIVE CONTROL — a step name that spells the command is not a run (REGRESSION)', () => {
    const named = RELEASE.replace(
      "      - name: Verify the live schema's security properties",
      '      - name: pnpm run db:verify',
    ).replace(DB_VERIFY, '        run: echo skipped');
    assert.notEqual(named, RELEASE, 'the db:verify step moved; this control is stale');
    assert.equal(named.includes(DB_VERIFY), false, 'the command is still in the workflow');
    assert.equal(named.includes('name: pnpm run db:verify'), true, 'the name no longer spells the command');
    assert.deepEqual(missing(named), ['db:verify']);
  });

  it('NEGATIVE CONTROL — continue-on-error does not cover the gate (REGRESSION)', () => {
    // The step still runs the words, and the job stays green when the gate fails.
    const soft = RELEASE.replace(DB_VERIFY, `        continue-on-error: true\n${DB_VERIFY}`);
    assert.notEqual(soft, RELEASE, 'the db:verify step moved; this control is stale');
    assert.deepEqual(missing(soft), ['db:verify']);
  });

  it('NEGATIVE CONTROL — a literal if: false does not cover the gate (REGRESSION)', () => {
    const dead = RELEASE.replace(DB_VERIFY, `        if: false\n${DB_VERIFY}`);
    assert.notEqual(dead, RELEASE, 'the db:verify step moved; this control is stale');
    assert.deepEqual(missing(dead), ['db:verify']);
  });

  it('counts a gate on its own line of a run block', () => {
    const blocked = RELEASE.replace(
      DB_VERIFY,
      '        run: |\n          echo preparing\n          pnpm run db:verify',
    );
    assert.notEqual(blocked, RELEASE, 'the db:verify step moved; this control is stale');
    assert.equal(blocked.includes(DB_VERIFY), false, 'the inline command is still there');
    assert.deepEqual(missing(blocked), []);
  });

  it('counts a gate after && or ;', () => {
    const chained = RELEASE.replace(DB_VERIFY, '        run: a && pnpm run db:verify');
    const sequenced = RELEASE.replace(DB_VERIFY, '        run: a; pnpm run db:verify');
    assert.notEqual(chained, RELEASE, 'the db:verify step moved; this control is stale');
    assert.notEqual(sequenced, RELEASE, 'the db:verify step moved; this control is stale');
    assert.deepEqual(missing(chained), []);
    assert.deepEqual(missing(sequenced), []);
  });

  it('still counts a step whose if is not a literal false', () => {
    // About a dozen real gate steps carry `if: ${{ !cancelled() ... }}`. Refusing every `if:` would
    // report those gates missing on the workflows as they stand.
    const conditional = RELEASE.replace(DB_VERIFY, `        if: \${{ !cancelled() }}\n${DB_VERIFY}`);
    assert.notEqual(conditional, RELEASE, 'the db:verify step moved; this control is stale');
    assert.deepEqual(missing(conditional), []);
    // An expression is not the literal boolean, even when the expression is `false`.
    const expression = `      - if: ${'$'}{{ false }}\n        run: pnpm run lint\n`;
    assert.equal(runsGate(expression, 'lint'), true);
  });

  it('NEGATIVE CONTROL — an unquoted echo or printf is not at command position (REGRESSION)', () => {
    // Quoting the whole command collapses it to one word, so it never reaches the position check.
    for (const script of ['echo pnpm run db:verify', "printf '%s' pnpm run db:verify"]) {
      const echoed = RELEASE.replace(DB_VERIFY, `        run: ${script}`);
      assert.notEqual(echoed, RELEASE, 'the db:verify step moved; this control is stale');
      assert.deepEqual(missing(echoed), ['db:verify'], script);
    }
  });

  it('NEGATIVE CONTROL — a separator inside quotes does not open a command (REGRESSION)', () => {
    const quotedSemi = RELEASE.replace(DB_VERIFY, "        run: echo 'a; pnpm run db:verify'");
    const quotedAnd = RELEASE.replace(DB_VERIFY, '        run: echo "a && pnpm run db:verify"');
    assert.notEqual(quotedSemi, RELEASE, 'the db:verify step moved; this control is stale');
    assert.notEqual(quotedAnd, RELEASE, 'the db:verify step moved; this control is stale');
    assert.deepEqual(missing(quotedSemi), ['db:verify']);
    assert.deepEqual(missing(quotedAnd), ['db:verify']);
  });

  it('NEGATIVE CONTROL — an escaped semicolon or quote stays inside echo (REGRESSION)', () => {
    for (const command of [
      String.raw`echo skipped\; pnpm run db:verify`,
      String.raw`echo "a \"; pnpm run db:verify"`,
      String.raw`echo "a \"; pnpm run db:verify; ignored"`,
    ]) {
      const text = RELEASE.replace(DB_VERIFY, `        run: ${command}`);
      assert.notEqual(text, RELEASE, 'the db:verify step moved; this control is stale');
      assert.deepEqual(missing(text), ['db:verify'], command);
    }
  });

  it('NEGATIVE CONTROL — a trailing YAML comment does not hide a boolean skip (REGRESSION)', () => {
    const commented = RELEASE.replace(DB_VERIFY, `        continue-on-error: true # flaky\n${DB_VERIFY}`);
    assert.notEqual(commented, RELEASE, 'the db:verify step moved; this control is stale');
    assert.deepEqual(missing(commented), ['db:verify']);
  });

  it('NEGATIVE CONTROL — a capitalised boolean is still a skip (REGRESSION)', () => {
    const soft = RELEASE.replace(DB_VERIFY, `        continue-on-error: True\n${DB_VERIFY}`);
    const dead = RELEASE.replace(DB_VERIFY, `        if: False\n${DB_VERIFY}`);
    assert.notEqual(soft, RELEASE, 'the db:verify step moved; this control is stale');
    assert.notEqual(dead, RELEASE, 'the db:verify step moved; this control is stale');
    assert.deepEqual(missing(soft), ['db:verify']);
    assert.deepEqual(missing(dead), ['db:verify']);
  });

  it('NEGATIVE CONTROL — continue-on-error after a run block still skips (REGRESSION)', () => {
    const after = RELEASE.replace(
      DB_VERIFY,
      '        run: |\n          pnpm run db:verify\n        continue-on-error: true',
    );
    assert.notEqual(after, RELEASE, 'the db:verify step moved; this control is stale');
    assert.equal(after.includes(DB_VERIFY), false, 'the inline command is still there');
    assert.deepEqual(missing(after), ['db:verify']);
  });

  it('keeps a hash inside a YAML-quoted value and strips a comment outside it', () => {
    const kept = RELEASE.replace(DB_VERIFY, `        run: 'echo "hello #"; pnpm run db:verify' # ship`);
    assert.notEqual(kept, RELEASE, 'the db:verify step moved; this control is stale');
    assert.deepEqual(missing(kept), []);
    const commented = RELEASE.replace(DB_VERIFY, '        run: echo "hello #"; pnpm run db:verify');
    assert.notEqual(commented, RELEASE, 'the db:verify step moved; this control is stale');
    assert.deepEqual(missing(commented), ['db:verify']);
  });

  it('folds a > block the way YAML does, and still counts a command that survives the fold', () => {
    const echoed = RELEASE.replace(
      DB_VERIFY,
      '        run: >\n          echo Run locally:\n          pnpm run db:verify',
    );
    const alone = RELEASE.replace(DB_VERIFY, '        run: > # ship\n          pnpm run db:verify');
    const broken = RELEASE.replace(
      DB_VERIFY,
      '        run: >\n          echo preparing\n\n          pnpm run db:verify',
    );
    const indented = RELEASE.replace(
      DB_VERIFY,
      '        run: >\n          echo preparing\n            pnpm run db:verify',
    );
    assert.notEqual(echoed, RELEASE, 'the db:verify step moved; this control is stale');
    assert.notEqual(alone, RELEASE, 'the db:verify step moved; this control is stale');
    assert.notEqual(broken, RELEASE, 'the db:verify step moved; this control is stale');
    assert.notEqual(indented, RELEASE, 'the db:verify step moved; this control is stale');
    assert.deepEqual(missing(echoed), ['db:verify']);
    assert.deepEqual(missing(alone), []);
    assert.deepEqual(missing(broken), []);
    assert.deepEqual(missing(indented), []);
  });

  it('NEGATIVE CONTROL — a heredoc body is not command position (REGRESSION)', () => {
    const forms = ["<<'EOF'", '<<EOF', '<<-EOF'];
    for (const opener of forms) {
      const body = RELEASE.replace(
        DB_VERIFY,
        `        run: |\n          cat ${opener}\n          pnpm run db:verify\n          EOF`,
      );
      assert.notEqual(body, RELEASE, 'the db:verify step moved; this control is stale');
      assert.deepEqual(missing(body), ['db:verify'], opener);
    }
  });

  it('counts a command after a heredoc terminator', () => {
    const after = RELEASE.replace(
      DB_VERIFY,
      "        run: |\n          cat <<'EOF'\n          echo inside\n          EOF\n          pnpm run db:verify",
    );
    assert.notEqual(after, RELEASE, 'the db:verify step moved; this control is stale');
    assert.deepEqual(missing(after), []);
  });

  it('requires each heredoc terminator, with tabs stripped only for <<-', () => {
    const block = [
      '        run: |',
      "          cat <<'FIRST' <<-SECOND",
      '          FIRST',
      '          pnpm run db:verify',
      '          \tSECOND',
    ].join('\n');
    const hidden = RELEASE.replace(DB_VERIFY, block);
    assert.notEqual(hidden, RELEASE, 'the db:verify step moved; this control is stale');
    assert.deepEqual(missing(hidden), ['db:verify']);
    assert.deepEqual(missing(RELEASE.replace(DB_VERIFY, `${block}\n          pnpm run db:verify`)), []);
    const noTabStripping = RELEASE.replace(
      DB_VERIFY,
      '        run: |\n          cat <<EOF\n          \tEOF\n          pnpm run db:verify\n          EOF',
    );
    assert.deepEqual(missing(noTabStripping), ['db:verify']);
  });

  it('NEGATIVE CONTROL — the next line of a quoted string is not command position (REGRESSION)', () => {
    const spanned = RELEASE.replace(
      DB_VERIFY,
      "        run: |\n          echo 'Before release, run:\n          pnpm run db:verify'",
    );
    const resumed = RELEASE.replace(
      DB_VERIFY,
      "        run: |\n          echo 'Before release, run:\n          pnpm run db:verify'\n          pnpm run db:verify",
    );
    assert.notEqual(spanned, RELEASE, 'the db:verify step moved; this control is stale');
    assert.notEqual(resumed, RELEASE, 'the db:verify step moved; this control is stale');
    assert.deepEqual(missing(spanned), ['db:verify']);
    assert.deepEqual(missing(resumed), []);
  });

  it('preserves hash-prefixed lines in quotes and ignores shell comments outside quotes', () => {
    const quoted = RELEASE.replace(
      DB_VERIFY,
      "        run: |\n          echo 'message\n          # end quote'\n          pnpm run db:verify",
    );
    const comment = RELEASE.replace(
      DB_VERIFY,
      '        run: |\n          echo hi; # comment; pnpm run db:verify',
    );
    assert.notEqual(quoted, RELEASE, 'the db:verify step moved; this control is stale');
    assert.notEqual(comment, RELEASE, 'the db:verify step moved; this control is stale');
    assert.deepEqual(missing(quoted), []);
    assert.deepEqual(missing(comment), ['db:verify']);
  });

  it('NEGATIVE CONTROL — `||` after the gate swallows the failure (REGRESSION)', () => {
    for (const tail of ['true', 'echo failed', ':']) {
      const soft = RELEASE.replace(DB_VERIFY, `        run: pnpm run db:verify || ${tail}`);
      assert.notEqual(soft, RELEASE, 'the db:verify step moved; this control is stale');
      assert.deepEqual(missing(soft), ['db:verify'], `|| ${tail}`);
    }
  });

  it('counts a gate that is followed by && or ;', () => {
    const chained = RELEASE.replace(DB_VERIFY, '        run: pnpm run db:verify && true');
    const sequenced = RELEASE.replace(DB_VERIFY, '        run: pnpm run db:verify; true');
    assert.notEqual(chained, RELEASE, 'the db:verify step moved; this control is stale');
    assert.notEqual(sequenced, RELEASE, 'the db:verify step moved; this control is stale');
    assert.deepEqual(missing(chained), []);
    assert.deepEqual(missing(sequenced), []);
  });

  it('accepts assignments, flags, quotes, pipelines, and a gate after ||', () => {
    const cases = [
      ['        run: FOO=1 pnpm run db:verify', 'assignment'],
      ['        run: pnpm run db:verify -- --flag', 'flag'],
      ["        run: pnpm run 'db:verify'", 'quoted word'],
      ['        run: true | pnpm run db:verify', 'pipe'],
      ['        run: false || pnpm run db:verify', 'after ||'],
      ['        run: pnpm run db:verify # || true', 'commented ||'],
    ];
    for (const [script, label] of cases) {
      const text = RELEASE.replace(DB_VERIFY, script);
      assert.notEqual(text, RELEASE, 'the db:verify step moved; this control is stale');
      assert.deepEqual(missing(text), [], label);
    }
  });

  it('preserves escaped whitespace and literal backslashes in shell words', () => {
    for (const command of [String.raw`FOO=a\ pnpm run db:verify`, String.raw`pnpm run "db\:verify"`]) {
      const text = RELEASE.replace(DB_VERIFY, `        run: ${command}`);
      assert.notEqual(text, RELEASE, 'the db:verify step moved; this control is stale');
      assert.deepEqual(missing(text), ['db:verify'], command);
    }
  });

  function ciMissing(text) {
    const jobs = parseWorkflow(text);
    return gatesInVerify(PKG).filter(
      (gate) => ![...jobs.values()].some((job) => runsGate(job.body.join('\n'), gate)),
    );
  }

  it('NEGATIVE CONTROL — a job-level if: false disables every step in the job (REGRESSION)', () => {
    const disabled = CI.replace('\n  test:\n', '\n  test:\n    if: False # off\n');
    assert.notEqual(disabled, CI, 'the test job moved; this control is stale');
    // `test` and `db:verify` are the gates that job alone runs.
    assert.deepEqual(ciMissing(disabled), ['test', 'db:verify']);
  });

  it('NEGATIVE CONTROL — a job-level continue-on-error disables every step in the job (REGRESSION)', () => {
    const soft = CI.replace('\n  test:\n', '\n  test:\n    continue-on-error: True # flaky\n');
    assert.notEqual(soft, CI, 'the test job moved; this control is stale');
    assert.deepEqual(ciMissing(soft), ['test', 'db:verify']);
  });

  it('a job-level skip does not strike a gate that another job runs', () => {
    const text = [
      'jobs:',
      '  kept:',
      '    runs-on: x',
      '    steps:',
      '      - run: pnpm run lint',
      '  dropped:',
      '    continue-on-error: true',
      '    runs-on: x',
      '    steps:',
      '      - run: pnpm run db:verify',
      '  build:',
      '    needs: [kept, dropped]',
      '    runs-on: x',
      '    steps:',
      '      - run: echo built',
      '',
    ].join('\n');
    assert.deepEqual(coverage(parseWorkflow(text), ['lint', 'db:verify']).missing, ['db:verify']);
  });
});

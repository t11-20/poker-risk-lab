#!/usr/bin/env node
/**
 * Gate: the release pipeline runs every gate in `pnpm run verify`.
 * It reads the `for gate in ...` clause of `verify` and fails when a gate does not run in release.yml's
 * artefact job or a job it transitively `needs`, or nowhere in ci.yml, so adding a gate is a
 * three-file change.
 * The check looks for simple `pnpm run` commands in step scripts and excludes commands followed by `||`
 * and jobs or steps with literal `if: false` or `continue-on-error: true`.
 *
 * Run with:  node scripts/release-gate-coverage.mjs
 */

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const ARTEFACT_JOB = 'build';

// The `for gate in ... ; do` clause is the list, so it is read rather than copied.
export function gatesInVerify(packageJson) {
  const verify = packageJson?.scripts?.verify;
  if (typeof verify !== 'string') throw new Error('package.json has no `verify` script to read gates from');
  const clause = /for\s+gate\s+in\s+([^;]+);\s*do/u.exec(verify);
  if (clause === null) {
    throw new Error(
      'the `verify` script no longer has a `for gate in ...; do` clause, so this gate cannot read ' +
        'the gate list. It was rewritten in a shape this parser does not know — teach it the new ' +
        'shape rather than deleting the check, or the coverage claim becomes unfounded.',
    );
  }
  const gates = clause[1].trim().split(/\s+/u).filter(Boolean);
  if (gates.length === 0) throw new Error('parsed an EMPTY gate list out of `verify`');
  return gates;
}

// A hand-rolled parser, to avoid a YAML dependency. It accepts the three `needs` shapes GitHub
// allows, and `assertParserSawTheFile` refuses a parse that found no jobs.
function unquote(value) {
  return value.trim().replace(/^["']|["']$/gu, '');
}

export function parseWorkflow(text) {
  const lines = text.split('\n');
  const jobsAt = lines.findIndex((line) => /^jobs:\s*$/u.test(line));
  if (jobsAt === -1) throw new Error('no top-level `jobs:` key; this is not a workflow this gate can read');

  const jobs = new Map();
  let current = null;
  let blockIndent = null;
  for (const raw of lines.slice(jobsAt + 1)) {
    const header = /^ {2}([A-Za-z][\w-]*):\s*$/u.exec(raw);
    if (header !== null) {
      current = { id: header[1], needs: [], body: [] };
      jobs.set(current.id, current);
      blockIndent = null;
      continue;
    }
    if (current === null) continue;
    const comment = /^\s*#/u.test(raw);
    if (!comment && /^\S/u.test(raw)) break; // left the `jobs:` block entirely
    if (blockIndent !== null && endsBlock(raw, blockIndent)) blockIndent = null;
    if (comment) {
      // A hash-prefixed line in a run block can be part of a quoted string or heredoc.
      if (blockIndent !== null) current.body.push(raw);
      continue;
    }
    current.body.push(raw);
    const step = readStepKey(raw);
    if (step?.name === 'run' && blockStyle(stripYamlComment(step.value)) !== null) blockIndent = step.indent;

    // `.*?`, not `.+?`. A bare `needs:` opening a block sequence has nothing after the colon.
    const declaration = /^ {4}needs:\s*(.*?)\s*$/u.exec(raw);
    if (declaration !== null) {
      const value = declaration[1];
      const flow = /^\[(.*)\]$/u.exec(value);
      if (flow !== null) {
        current.needs.push(...flow[1].split(',').map(unquote).filter(Boolean));
        current.needsBlockOpen = false;
      } else if (value === '') {
        current.needsBlockOpen = true;
      } else {
        current.needs.push(unquote(value));
        current.needsBlockOpen = false;
      }
      continue;
    }
    if (current.needsBlockOpen === true) {
      const item = /^ {6}-\s*(.+?)\s*$/u.exec(raw);
      if (item !== null) {
        current.needs.push(unquote(item[1]));
        continue;
      }
      current.needsBlockOpen = false;
    }
  }
  return jobs;
}

export function withAncestors(jobs, id) {
  const seen = new Set();
  const stack = [id];
  while (stack.length > 0) {
    const next = stack.pop();
    if (next === undefined || seen.has(next)) continue;
    seen.add(next);
    for (const parent of jobs.get(next)?.needs ?? []) stack.push(parent);
  }
  return seen;
}

function indentOf(line) {
  return /^ */u.exec(line)[0].length;
}

function endsBlock(line, keyIndent) {
  return line.trim() !== '' && indentOf(line) <= keyIndent;
}

function blockStyle(scalar) {
  if (scalar === '') return '>';
  return /^([|>])[+-]?$/u.exec(scalar)?.[1] ?? null;
}

function escapesNext(quote, next) {
  return quote === null || (quote === '"' && ['$', '`', '"', '\\', '\n'].includes(next));
}

function stripYamlComment(value) {
  const scalar = value.trimStart();
  // YAML quotes matter only at the start of the scalar. Shell quotes inside a plain scalar do not.
  const quoted = /^(?:'(?:[^']|'')*'|"(?:[^"\\]|\\.)*")(?=$|[ \t])/u.exec(scalar);
  const start = quoted?.[0].length ?? 0;
  const comment = /(?:^|[ \t])#/u.exec(scalar.slice(start));
  return (comment === null ? scalar : scalar.slice(0, start + comment.index)).trimEnd();
}

function inlineScript(scalar) {
  if (scalar.startsWith("'")) {
    return /^'(?:[^']|'')*'$/u.test(scalar) ? scalar.slice(1, -1).replaceAll("''", "'") : '';
  }
  if (!scalar.startsWith('"')) return scalar;
  try {
    return JSON.parse(scalar);
  } catch {
    return '';
  }
}

// Bare YAML booleans only. `if: ${{ !cancelled() }}` is how the browser gates run, and this file does
// not evaluate expressions — treating `${{ false }}` as false would be a guess.
function isBareBoolean(value, word) {
  return stripYamlComment(value).toLowerCase() === word;
}

function isDisabled(name, value) {
  return (
    (name === 'continue-on-error' && isBareBoolean(value, 'true')) ||
    (name === 'if' && isBareBoolean(value, 'false'))
  );
}

function readStepKey(raw) {
  const dashed = /^( {6}- )([\w-]+):\s*(.*)$/u.exec(raw);
  if (dashed !== null) return { name: dashed[2], value: dashed[3], indent: dashed[1].length };
  const keyed = /^( {8})([\w-]+):\s*(.*)$/u.exec(raw);
  if (keyed !== null) return { name: keyed[2], value: keyed[3], indent: keyed[1].length };
  return null;
}

function noteRunKey(name, value, indent, state) {
  if (isDisabled(name, value)) state.disqualified = true;
  if (name !== 'run') return;
  const scalar = stripYamlComment(value);
  const style = blockStyle(scalar);
  if (style !== null) {
    state.block = { indent, folded: style === '>', lines: [] };
  } else state.scripts.push(inlineScript(scalar));
}

function finishBlock(state) {
  const block = state.block;
  state.block = null;
  if (block === null) return;
  const firstContent = block.lines.find((line) => line.trim() !== '');
  if (firstContent === undefined) return;
  const base = indentOf(firstContent);
  const lines = block.lines.map((line) => line.slice(base));
  state.scripts.push(block.folded ? foldBlock(lines) : lines.join('\n'));
}

function consumeRunLine(raw, state) {
  const key = readStepKey(raw);
  if (state.block !== null) {
    // A key after the block is part of the step. Swallowing it would hide continue-on-error.
    if (endsBlock(raw, state.block.indent)) finishBlock(state);
    else {
      state.block.lines.push(raw);
      return;
    }
  }
  if (key === null) return;
  noteRunKey(key.name, key.value, key.indent, state);
}

// Between ordinary lines YAML folds a single break to a space, or removes one break from a blank run.
function foldBlock(lines) {
  let script = '';
  let previous = '';
  let blanks = 0;
  for (const line of lines) {
    if (line === '') {
      blanks += 1;
      continue;
    }
    if (previous === '') script += '\n'.repeat(blanks);
    else if (/^[ \t]/u.test(previous) || /^[ \t]/u.test(line)) script += '\n'.repeat(blanks + 1);
    else script += blanks === 0 ? ' ' : '\n'.repeat(blanks);
    script += line;
    previous = line;
    blanks = 0;
  }
  return script + '\n'.repeat(blanks);
}

// `&&`, `||`, `;` and `|` start a new simple command. The same characters inside quotes, a heredoc
// body, or a backslash escape do not. `||` is recorded because it swallows the command's failure.
function simpleCommands(script) {
  const commands = [];
  const heredocs = [];
  let current = '';
  let quote = null;
  let atWordStart = true;
  let inHeredoc = false;
  const push = (followedBy) => {
    if (current.trim() !== '') commands.push({ text: current, followedBy });
    current = '';
    atWordStart = true;
  };
  for (const line of script.split('\n')) {
    if (inHeredoc) {
      const { delimiter, stripTabs } = heredocs[0];
      const body = stripTabs ? line.replace(/^\t+/u, '') : line;
      if (body === delimiter) heredocs.shift();
      inHeredoc = heredocs.length > 0;
      continue;
    }
    let continued = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      const next = line[i + 1];
      if (ch === '\\' && escapesNext(quote, next ?? '\n')) {
        if (next === undefined) {
          continued = true;
          break;
        }
        current += ch + next;
        atWordStart = false;
        i += 1;
        continue;
      }
      if (quote !== null) {
        current += ch;
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
        current += ch;
        atWordStart = false;
        continue;
      }
      if (ch === '#' && atWordStart) break;
      if (ch === '<' && next === '<') {
        const redirection = /^(<<<|<<-?)/u.exec(line.slice(i))[0];
        current += redirection;
        i += redirection.length - 1;
        if (redirection !== '<<<') {
          const word = /^[ \t]*(?:'[^']*'|"(?:\\.|[^"\\])*"|\\.|[^ \t|&;()<>\\'"])+/u.exec(line.slice(i + 1));
          if (word !== null) {
            heredocs.push({ delimiter: shellWords(word[0])[0], stripTabs: redirection === '<<-' });
            current += word[0];
            i += word[0].length;
          }
        }
        atWordStart = false;
        continue;
      }
      if (ch === ';') {
        push(';');
        continue;
      }
      if ((ch === '&' || ch === '|') && next === ch) {
        push(ch === '|' ? '||' : '&&');
        i += 1;
        continue;
      }
      if (ch === '|') {
        push('|');
        continue;
      }
      current += ch;
      atWordStart = ch === ' ' || ch === '\t';
    }
    if (continued) continue;
    if (quote !== null) {
      current += '\n';
      continue;
    }
    inHeredoc = heredocs.length > 0;
    push('\n');
  }
  return commands;
}

function shellWords(command) {
  const words = [];
  let current = '';
  let quote = null;
  let started = false;
  const push = () => {
    if (started) words.push(current);
    current = '';
    started = false;
  };
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    const next = command[i + 1];
    if (ch === '\\' && next !== undefined && escapesNext(quote, next)) {
      current += next;
      i += 1;
      started = true;
      continue;
    }
    if (quote !== null) {
      if (ch === quote) quote = null;
      else current += ch;
      started = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      started = true;
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      push();
      continue;
    }
    current += ch;
    started = true;
  }
  push();
  return words;
}

// The command is `pnpm`, then `run`, then the gate as its own word, so `test` does not match
// `test:a11y`. A leading `NAME=value` is an assignment. Arguments of `echo` or `printf` are not.
// `||` after the command swallows a failure, the way `continue-on-error: true` does.
function commandRunsGate(script, gate) {
  for (const command of simpleCommands(script)) {
    if (command.followedBy === '||') continue;
    const words = shellWords(command.text);
    let index = 0;
    while (index < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(words[index])) index += 1;
    if (words[index] === 'pnpm' && words[index + 1] === 'run' && words[index + 2] === gate) return true;
  }
  return false;
}

function finishRunState(state, gate) {
  finishBlock(state);
  if (state.disqualified) return false;
  return state.scripts.some((script) => commandRunsGate(script, gate));
}

function stepRunsGate(lines, gate) {
  const state = { disqualified: false, block: null, scripts: [] };
  for (const line of lines) consumeRunLine(line.replace(/\r$/u, ''), state);
  return finishRunState(state, gate);
}

function stepsOfBody(lines) {
  const steps = [];
  for (const line of lines) {
    if (/^ {6}- /u.test(line)) steps.push([line]);
    else if (steps.length > 0) steps[steps.length - 1].push(line);
  }
  return steps;
}

// Indent 4 is a job key, above every step. `runsGate` takes one job: joining jobs would let one
// job's `if: false` strike a gate that a different job runs.
function jobLevelSkip(lines) {
  for (const line of lines) {
    const key = /^ {4}([\w-]+):\s*(.*)$/u.exec(line.replace(/\r$/u, ''));
    if (key !== null && isDisabled(key[1], key[2])) return true;
  }
  return false;
}

export function runsGate(text, gate) {
  const lines = text.split('\n');
  if (jobLevelSkip(lines)) return false;
  return stepsOfBody(lines).some((step) => stepRunsGate(step, gate));
}

export function coverage(jobs, gates, sink = ARTEFACT_JOB) {
  if (!jobs.has(sink)) {
    throw new Error(
      `the workflow has no \`${sink}\` job, so this gate cannot tell which jobs run before an ` +
        'artefact exists. Rename the check or the job — do not leave it reporting on nothing.',
    );
  }
  const gating = withAncestors(jobs, sink);
  const bodies = [...gating].map((id) => (jobs.get(id)?.body ?? []).join('\n'));
  const runs = (gate) => bodies.some((body) => runsGate(body, gate));
  const runsVerifyWholesale = runs('verify');
  return {
    gating: [...gating].sort(),
    covered: gates.filter((gate) => runsVerifyWholesale || runs(gate)),
    missing: gates.filter((gate) => !runsVerifyWholesale && !runs(gate)),
  };
}

export function assertParserSawTheFile(jobs, label) {
  if (jobs.size < 2) {
    throw new Error(
      `${label}: parsed ${jobs.size} job(s). A workflow with fewer than two jobs is not one this ` +
        'repository has; the parser has stopped understanding the file and every coverage claim ' +
        'below it would be vacuous.',
    );
  }
}

function main() {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
  const gates = gatesInVerify(pkg);
  const problems = [];

  const releasePath = join(REPO_ROOT, '.github', 'workflows', 'release.yml');
  const release = parseWorkflow(readFileSync(releasePath, 'utf8'));
  assertParserSawTheFile(release, 'release.yml');
  const released = coverage(release, gates);

  console.log(`verify declares ${gates.length} gates: ${gates.join(' ')}`);
  console.log(
    `release.yml: ${released.gating.length} job(s) run before an artefact exists ` +
      `(${released.gating.join(', ')})`,
  );
  console.log(`  covered: ${released.covered.length}/${gates.length}`);
  if (released.missing.length > 0) {
    problems.push(
      `release.yml builds an immutable artefact without running ${released.missing.length} of the ` +
        `${gates.length} gates in \`pnpm run verify\`: ${released.missing.join(', ')}. ` +
        `Add them to a job that \`${ARTEFACT_JOB}\` transitively needs — beside it is not enough, ` +
        'because the artefact is still built, scanned, staged and offered for signing when a ' +
        'parallel job goes red.',
    );
  }

  // The weaker claim for the pull-request workflow: every gate runs somewhere in ci.yml.
  const ciPath = join(REPO_ROOT, '.github', 'workflows', 'ci.yml');
  const ci = parseWorkflow(readFileSync(ciPath, 'utf8'));
  assertParserSawTheFile(ci, 'ci.yml');
  const ciBodies = [...ci.values()].map((job) => job.body.join('\n'));
  const ciRuns = (gate) => ciBodies.some((body) => runsGate(body, gate));
  const ciMissing = ciRuns('verify') ? [] : gates.filter((gate) => !ciRuns(gate));
  console.log(`ci.yml:      covered ${gates.length - ciMissing.length}/${gates.length}`);
  if (ciMissing.length > 0) {
    problems.push(
      `ci.yml runs none of these gates in any job: ${ciMissing.join(', ')}. A gate no workflow ` +
        'runs is a gate only developers who type `pnpm run verify` will ever see fail.',
    );
  }

  if (problems.length > 0) {
    console.error('');
    for (const problem of problems) console.error(`FAIL: ${problem}\n`);
    process.exit(1);
  }
  console.log('\nevery gate in `verify` runs before an artefact exists, and again in ci.yml.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();

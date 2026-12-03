#!/usr/bin/env node
/**
 * Reads enrolments.mjs source to prove go-live 6.3's ordering promises. `--dry-run` returns, and an
 * unresolved identifier refuses the batch, before anything is written, in one transaction.
 * Structural rather than driven, because the likely regression is a reorder, and this needs no
 * database. `enrolments-database.test.ts` covers what a grant does.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI_PATH = resolve(dirname(fileURLToPath(import.meta.url)), 'enrolments.mjs');
const SOURCE = readFileSync(CLI_PATH, 'utf8');

export function functionBody(source, name) {
  const lines = source.split('\n');
  const start = lines.findIndex((line) => line.startsWith(`async function ${name}(`));
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^(?:async )?function \w+\(|^const \w+ = /u.test(line));
  return rest.slice(0, end === -1 ? undefined : end).join('\n');
}

// The repository calls are listed too, so a write moved out of the transaction is still seen.
export function firstWriteIndex(body) {
  const marks = ['sql.begin(', 'enrolments.grant(', 'enrolments.revoke(', 'enrolments.createCohort(']
    .map((mark) => body.indexOf(mark))
    .filter((at) => at !== -1);
  return marks.length === 0 ? -1 : Math.min(...marks);
}

// Measured at the `return`, not at the flag test.
export function dryRunReturnIndex(body) {
  const guard = body.indexOf("options.flags.has('dry-run')");
  if (guard === -1) return -1;
  const ret = body.indexOf('return;', guard);
  return ret === -1 ? -1 : ret;
}

const WRITING_COMMANDS = ['commandGrant', 'commandRevoke'];

describe('the enrolment CLI cannot write before it has refused', () => {
  it('finds both writing commands, so a clean result is not an empty scan', () => {
    for (const name of WRITING_COMMANDS) {
      const body = functionBody(SOURCE, name);
      assert.ok(body !== null, `${name} is no longer a top-level async function; this guard is stale`);
      assert.ok(
        firstWriteIndex(body) !== -1,
        `${name} contains no write this guard recognises. Either it stopped writing — in which ` +
          'case say so here — or it writes by a spelling `firstWriteIndex` does not know, and ' +
          'every ordering assertion below it is vacuous.',
      );
    }
  });

  it('--dry-run returns before anything is written (REGRESSION)', () => {
    for (const name of WRITING_COMMANDS) {
      const body = functionBody(SOURCE, name);
      const dry = dryRunReturnIndex(body);
      const write = firstWriteIndex(body);
      assert.notEqual(dry, -1, `${name} no longer has a --dry-run early return`);
      assert.ok(
        dry < write,
        `${name} writes before its --dry-run return, so --dry-run writes. go-live 6.3 tells an ` +
          'operator to rely on it.',
      );
    }
  });

  it('an unresolved identifier refuses the batch before anything is written (REGRESSION)', () => {
    for (const name of WRITING_COMMANDS) {
      const body = functionBody(SOURCE, name);
      const refuse = body.indexOf('refuseUnresolved(');
      const write = firstWriteIndex(body);
      assert.notEqual(refuse, -1, `${name} no longer calls refuseUnresolved`);
      assert.ok(
        refuse < write,
        `${name} writes before refuseUnresolved, so a batch with an unresolved identifier is ` +
          'partly applied instead of refused',
      );
    }
  });

  it('the whole batch is ONE transaction, not one per learner (REGRESSION)', () => {
    // go-live 6.4. Moving the transaction inside the loop would pass every other check in this file.
    for (const name of WRITING_COMMANDS) {
      const body = functionBody(SOURCE, name);
      const begin = body.indexOf('sql.begin(');
      const loop = body.indexOf('for (const { user } of resolution.resolved)', begin === -1 ? 0 : begin);
      assert.notEqual(begin, -1, `${name} no longer opens a transaction`);
      assert.notEqual(
        loop,
        -1,
        `${name} no longer loops over the resolved learners inside its transaction, so this guard ` +
          'cannot tell whether the batch is still atomic',
      );
      assert.ok(
        begin < loop,
        `${name} opens its transaction inside the per-learner loop, so a batch is one transaction ` +
          'per learner and a closed terminal leaves a class partly enrolled',
      );
      assert.equal(
        body.split('sql.begin(').length - 1,
        1,
        `${name} opens more than one transaction; the batch is no longer one unit`,
      );
    }
  });

  it('NEGATIVE CONTROL — a write hoisted above either refusal is caught', () => {
    const body = functionBody(SOURCE, 'commandGrant');
    assert.ok(body !== null);

    const hoisted = `const outcomes = await sql.begin(async (tx) => []);\n${body}`;
    assert.ok(
      dryRunReturnIndex(hoisted) > firstWriteIndex(hoisted),
      'the check cannot see a write hoisted above the dry-run return',
    );
    assert.ok(
      hoisted.indexOf('refuseUnresolved(') > firstWriteIndex(hoisted),
      'the check cannot see a write hoisted above refuseUnresolved',
    );

    const withoutGuard = body.replace("if (options.flags.has('dry-run')) {", 'if (false) {');
    assert.notEqual(withoutGuard, body, 'the dry-run guard moved; this control is stale');
    assert.equal(dryRunReturnIndex(withoutGuard), -1);
  });

  it('a closed window is refused before the write, and before --dry-run returns (REGRESSION)', () => {
    for (const name of ['commandCohortCreate', 'commandGrant']) {
      const body = functionBody(SOURCE, name);
      assert.ok(body !== null, `${name} is no longer a top-level async function; this guard is stale`);
      const refuse = body.indexOf('refuseClosedWindow(');
      const write = firstWriteIndex(body);
      assert.notEqual(refuse, -1, `${name} no longer refuses a window that ends before it opens`);
      assert.ok(
        refuse < write,
        `${name} writes a window that ends before it opens, so the operator meets the constraint ` +
          'or stores a row that never entitles anyone',
      );
      const dry = dryRunReturnIndex(body);
      if (dry !== -1) {
        assert.ok(refuse < dry, `${name} --dry-run returns without refusing a closed window`);
      }
    }
  });

  it('cohort-create --dry-run returns before createCohort (REGRESSION)', () => {
    const body = functionBody(SOURCE, 'commandCohortCreate');
    assert.ok(
      body !== null,
      'commandCohortCreate is no longer a top-level async function; this guard is stale',
    );
    const dry = dryRunReturnIndex(body);
    const write = firstWriteIndex(body);
    assert.notEqual(dry, -1, 'commandCohortCreate no longer has a --dry-run early return');
    assert.notEqual(write, -1, 'commandCohortCreate contains no write this guard recognises');
    assert.ok(dry < write, 'commandCohortCreate writes on --dry-run, so a rehearsal creates the cohort');
  });

  it('a grant whose effective end is already past is refused before the write (REGRESSION)', () => {
    const body = functionBody(SOURCE, 'commandGrant');
    assert.ok(body !== null);
    const refuse = body.indexOf('refuseWindowAlreadyOver(');
    const write = firstWriteIndex(body);
    const dry = dryRunReturnIndex(body);
    assert.notEqual(refuse, -1, 'commandGrant no longer refuses a window that has already ended');
    assert.ok(
      refuse < write,
      'commandGrant writes an enrolment whose effective end is already at or before now',
    );
    assert.ok(
      refuse < dry,
      'commandGrant --dry-run returns without refusing a window that has already ended',
    );
    const create = functionBody(SOURCE, 'commandCohortCreate');
    assert.ok(create !== null);
    assert.equal(
      create.indexOf('refuseWindowAlreadyOver('),
      -1,
      'commandCohortCreate refuses a historical cohort, so the record the operator asked to keep is not written',
    );
  });

  it('NEGATIVE CONTROL — a closed-window refusal placed after the write is caught', () => {
    const body = functionBody(SOURCE, 'commandGrant');
    assert.ok(body !== null);
    const hoisted = body.replace('refuseClosedWindow(', 'sql.begin(async () => {}); refuseClosedWindow(');
    assert.notEqual(hoisted, body, 'the closed-window refusal moved; this control is stale');
    assert.ok(hoisted.indexOf('refuseClosedWindow(') > firstWriteIndex(hoisted));
    const afterDry = body.replace(
      'refuseClosedWindow(',
      "if (options.flags.has('dry-run')) return; refuseClosedWindow(",
    );
    assert.ok(dryRunReturnIndex(afterDry) < afterDry.indexOf('refuseClosedWindow('));
  });

  it('NEGATIVE CONTROL — a body it cannot parse is refused, not passed', () => {
    assert.equal(functionBody(SOURCE, 'commandThatDoesNotExist'), null);
    assert.equal(firstWriteIndex('const x = 1;'), -1);
    assert.equal(dryRunReturnIndex('const x = 1;'), -1);
  });
});

describe('the enrolment CLI prints the instants it will write before it writes them', () => {
  // A plain end date now means the next UTC midnight, so the operator must see that instant first.
  for (const name of ['commandCohortCreate', 'commandGrant']) {
    it(`${name} prints the window before its first write and before --dry-run returns (REGRESSION)`, () => {
      const body = functionBody(SOURCE, name);
      assert.ok(body !== null, `${name} is no longer a top-level async function; this guard is stale`);
      const printed = body.indexOf('describeWindow(');
      const write = firstWriteIndex(body);
      assert.notEqual(printed, -1, `${name} no longer prints the window it writes`);
      assert.notEqual(write, -1, `${name} contains no write this guard recognises`);
      assert.ok(printed < write, `${name} prints the window only after writing it`);
      const dry = dryRunReturnIndex(body);
      if (dry !== -1) assert.ok(printed < dry, `${name} --dry-run returns without printing the window`);
    });
  }
});

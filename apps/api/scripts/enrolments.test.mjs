/**
 * The enrolments.mjs argument and date parsers, whose failures are silent. No database.
 * Database behaviour is covered in `apps/api/test/enrolments-database.test.ts`.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArgs, parseInstant } from './enrolments.mjs';

describe('the enrolment CLI argument parser', () => {
  it('reads a command, values in both forms, flags and repeated --user', () => {
    const options = parseArgs([
      'grant',
      '--cohort',
      'spring-2026',
      '--by=J. Okafor',
      '--reference',
      'PO-4471',
      '--user',
      'usr_a',
      '--user',
      'usr_b',
      '--dry-run',
    ]);
    assert.equal(options.command, 'grant');
    assert.equal(options.values.get('cohort'), 'spring-2026');
    assert.equal(options.values.get('by'), 'J. Okafor');
    assert.equal(options.values.get('reference'), 'PO-4471');
    assert.deepEqual(options.users, ['usr_a', 'usr_b']);
    assert.equal(options.flags.has('dry-run'), true);
  });

  it('refuses an option it does not know (NEGATIVE CONTROL)', () => {
    assert.throws(() => parseArgs(['grant', '--refernce', 'PO-4471']), /Unknown option "--refernce"/u);
  });

  it('refuses a value option with nothing after it (NEGATIVE CONTROL)', () => {
    // A parser that read the next token unconditionally would take `--user` as the reference.
    assert.throws(() => parseArgs(['grant', '--reference']), /Option --reference needs a value/u);
    assert.throws(() => parseArgs(['grant', '--reference', '--user', 'usr_a']), /needs a value/u);
  });

  it('refuses a value handed to a bare flag, and a second command', () => {
    assert.throws(() => parseArgs(['grant', '--dry-run=yes']), /takes no value/u);
    assert.throws(() => parseArgs(['grant', 'revoke']), /One command at a time/u);
  });

  it('keeps an empty string as a value rather than treating it as absent', () => {
    // It must reach required() as empty and be refused there, not fall back to a default.
    const options = parseArgs(['grant', '--reference', '']);
    assert.equal(options.values.get('reference'), '');
  });
});

describe('the enrolment CLI date parser', () => {
  const read = (raw) => parseInstant(raw, '--expires').toISOString();

  it('reads a plain date as UTC midnight and an instant in the zone it names', () => {
    assert.equal(read('2026-06-26'), '2026-06-26T00:00:00.000Z');
    assert.equal(read('2028-02-29'), '2028-02-29T00:00:00.000Z');
    assert.equal(read('2000-02-29'), '2000-02-29T00:00:00.000Z');
    assert.equal(read('2026-06-26T17:00:00Z'), '2026-06-26T17:00:00.000Z');
    assert.equal(read('2026-06-26T17:00Z'), '2026-06-26T17:00:00.000Z');
    assert.equal(read('2026-06-26T17:00:00.250Z'), '2026-06-26T17:00:00.250Z');
    assert.equal(read('2026-06-26T17:00:00+02:00'), '2026-06-26T15:00:00.000Z');
    assert.equal(read('2026-06-26T17:00:00-04:00'), '2026-06-26T21:00:00.000Z');
    assert.equal(read('2026-12-31T23:59:59+00:00'), '2026-12-31T23:59:59.000Z');
  });

  it('ignores whitespace around the value, as --starts always has', () => {
    assert.equal(read(' 2026-06-26 '), '2026-06-26T00:00:00.000Z');
  });

  it('refuses anything Date cannot read (NEGATIVE CONTROL)', () => {
    // An `Invalid Date` would reach the column as NULL and grant an entitlement with no end.
    assert.throws(() => parseInstant('26/06/2026', '--expires'), /is not a date this can read/u);
    assert.throws(() => parseInstant('next tuesday', '--expires'), /is not a date this can read/u);
  });

  // Each of these is a date `new Date` reads without complaint, and would be written as one.
  const READ_WRONGLY_BY_DATE = {
    'a day February does not have': '2026-02-30',
    'a day June does not have': '2026-06-31',
    'a leap day outside a leap year': '2026-02-29',
    'a leap day in a century year': '2100-02-29',
    'month 13': '2026-13-01',
    'day zero': '2026-06-00',
    'an impossible day inside an instant': '2026-02-30T10:00:00Z',
    'hour 24': '2026-06-26T24:00:00Z',
    'minute 60': '2026-06-26T17:60:00Z',
    'second 60': '2026-06-26T17:00:60Z',
    'an offset of 24 hours': '2026-06-26T17:00:00+24:00',
    'a time with no zone': '2026-06-26T17:00',
    'a time with seconds and no zone': '2026-06-26T17:00:00',
    'a space for the T, with no zone': '2026-06-26 17:00',
    'a space for the T, with a zone': '2026-06-26 17:00Z',
    'an offset with no colon': '2026-06-26T17:00:00+0200',
    'a lowercase zone': '2026-06-26T17:00:00z',
    'more precision than is kept': '2026-06-26T17:00:00.1234Z',
    'a month name': 'June 26 2026',
    'a day and a month with no year': '26 June',
    'a bare number': '1',
    'a two-digit year': '26-06-26',
    'an unpadded month': '2026-6-26',
    'an empty value': '',
  };

  for (const [why, raw] of Object.entries(READ_WRONGLY_BY_DATE)) {
    it(`refuses ${why}, "${raw}" (NEGATIVE CONTROL)`, () => {
      assert.throws(() => parseInstant(raw, '--expires'), /--expires ".*" is not a date this can read/u);
    });
  }
});

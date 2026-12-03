/**
 * The enrolments.mjs argument and date parsers, whose failures are silent. No database.
 * Database behaviour is covered in `apps/api/test/enrolments-database.test.ts`.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  cohortPeriod,
  describeWindow,
  effectiveWindow,
  grantWindow,
  parseArgs,
  parseInstant,
} from './enrolments.mjs';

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
    assert.equal(read('2026-06-26T17:00:00-00:00'), '2026-06-26T17:00:00.000Z');
    // +14:00 and -12:00 are the edges of a civil offset. One minute past either is refused below.
    assert.equal(read('2026-06-26T17:00:00+14:00'), '2026-06-26T03:00:00.000Z');
    assert.equal(read('2026-06-26T17:00:00-12:00'), '2026-06-27T05:00:00.000Z');
    assert.equal(read('2026-06-26T00:00:00+14:00'), '2026-06-25T10:00:00.000Z');
  });

  it('refuses an offset outside -12:00 to +14:00 (NEGATIVE CONTROL)', () => {
    for (const raw of [
      '2026-06-26T17:00:00+23:59',
      '2026-06-26T17:00:00+14:01',
      '2026-06-26T17:00:00-12:01',
      '2026-06-26T17:00:00+15:00',
      '2026-06-26T17:00:00-13:00',
    ]) {
      assert.throws(() => parseInstant(raw, '--expires'), /--expires ".*" is not a date this can read/u);
    }
  });

  it('ignores whitespace around the value, as --starts always has', () => {
    assert.equal(read(' 2026-06-26 '), '2026-06-26T00:00:00.000Z');
  });

  it('refuses anything Date cannot read (NEGATIVE CONTROL)', () => {
    // An `Invalid Date` would reach the column as NULL and grant an entitlement with no end.
    assert.throws(() => parseInstant('26/06/2026', '--expires'), /is not a date this can read/u);
    assert.throws(() => parseInstant('next tuesday', '--expires'), /is not a date this can read/u);
  });

  // `new Date` reads each of these as some date, so the old parser wrote it.
  const READ_WRONGLY_BY_DATE = {
    'a day February does not have': '2026-02-30',
    'a day June does not have': '2026-06-31',
    'a leap day outside a leap year': '2026-02-29',
    'a leap day in a century year': '2100-02-29',
    'an impossible day inside an instant': '2026-02-30T10:00:00Z',
    'hour 24': '2026-06-26T24:00:00Z',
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
    'an unpadded month': '2026-6-26',
  };

  // The old parser refused these as well; they stay so a looser rewrite cannot let them through.
  const REFUSED_BY_DATE_AS_WELL = {
    'month 13': '2026-13-01',
    'day zero': '2026-06-00',
    'minute 60': '2026-06-26T17:60:00Z',
    'second 60': '2026-06-26T17:00:60Z',
    'an offset of 24 hours': '2026-06-26T17:00:00+24:00',
    'a two-digit year': '26-06-26',
    'an empty value': '',
  };

  for (const [why, raw] of Object.entries({ ...READ_WRONGLY_BY_DATE, ...REFUSED_BY_DATE_AS_WELL })) {
    it(`refuses ${why}, "${raw}" (NEGATIVE CONTROL)`, () => {
      assert.throws(() => parseInstant(raw, '--expires'), /--expires ".*" is not a date this can read/u);
    });
  }
});

describe('the enrolment CLI reads a plain end date as the whole of that UTC day', () => {
  const cohortCreate = (...rest) => cohortPeriod(parseArgs(['cohort-create', ...rest]));
  const grant = (...rest) => grantWindow(parseArgs(['grant', ...rest]));

  it('ends a cohort at the UTC midnight after its last day, and starts it at its first (REGRESSION)', () => {
    const period = cohortCreate('--starts', '2026-03-02', '--ends', '2026-06-26');
    assert.equal(period.startsAt.toISOString(), '2026-03-02T00:00:00.000Z');
    assert.equal(period.endsAt?.toISOString(), '2026-06-27T00:00:00.000Z');
  });

  it('expires a grant at the UTC midnight after the day named (REGRESSION)', () => {
    const window = grant('--starts', '2026-03-02', '--expires=2026-06-26');
    assert.equal(window.startsAt?.toISOString(), '2026-03-02T00:00:00.000Z');
    assert.equal(window.expiresAt?.toISOString(), '2026-06-27T00:00:00.000Z');
  });

  it('takes an instant at its word, at either end', () => {
    const period = cohortCreate('--starts', '2026-03-02T09:00:00+01:00', '--ends', '2026-06-26T17:00:00Z');
    assert.equal(period.startsAt.toISOString(), '2026-03-02T08:00:00.000Z');
    assert.equal(period.endsAt?.toISOString(), '2026-06-26T17:00:00.000Z');
    assert.equal(
      grant('--expires', '2026-06-26T17:00:00Z').expiresAt?.toISOString(),
      '2026-06-26T17:00:00.000Z',
    );
  });

  it('leaves an absent end absent, and trims an end as it trims a start', () => {
    assert.equal(cohortCreate('--starts', '2026-03-02').endsAt, null);
    assert.deepEqual(grant(), { startsAt: null, expiresAt: null });
    assert.equal(grant('--expires', ' 2026-06-26 ').expiresAt?.toISOString(), '2026-06-27T00:00:00.000Z');
  });

  it('refuses a bad end date with the meaning a good one would have had (NEGATIVE CONTROL)', () => {
    assert.throws(
      () => cohortCreate('--starts', '2026-03-02', '--ends', '2026-06-31'),
      /--ends "2026-06-31" is not a date this can read.*next UTC midnight/u,
    );
    assert.throws(() => grant('--starts', '2026-02-30'), /--starts "2026-02-30" .*starts at UTC midnight/u);
  });

  it("seats the RUNBOOK example's class on its last day and not the day after (REGRESSION)", () => {
    // The worked example in §7.2 is what an operator copies, so it is read from the page itself.
    const runbook = readFileSync(new URL('../../../docs/RUNBOOK.md', import.meta.url), 'utf8');
    const example = /cohort-create [^\n]*\\\n\s*(--starts \S+ --ends \S+)/u.exec(runbook);
    assert.ok(example !== null, 'RUNBOOK.md no longer has a cohort-create example with --starts and --ends');
    const args = example[1].split(' ');
    const lastDay = args[3];
    const { endsAt } = cohortCreate(...args);
    assert.ok(endsAt !== null, 'the example names an end');
    assert.ok(new Date(`${lastDay}T23:59:59.999Z`) < endsAt, `nobody is seated on the last day, ${lastDay}`);
    assert.equal(endsAt.getTime() - new Date(`${lastDay}T00:00:00Z`).getTime(), 24 * 60 * 60 * 1000);
  });
});

describe('the window the enrolment CLI prints before it writes', () => {
  const at = (text) => new Date(text);
  const cohort = { startsAt: at('2026-03-02T00:00:00Z'), endsAt: at('2026-06-27T00:00:00Z') };

  it('mirrors greatest(starts) and least(ends), where an absent bound is unbounded', () => {
    const early = at('2026-01-10T12:00:00Z');
    assert.deepEqual(effectiveWindow({ startsAt: null, expiresAt: null }, cohort, early), {
      from: cohort.startsAt,
      until: cohort.endsAt,
    });
    const now = at('2026-04-01T12:00:00Z');
    const expiresAt = at('2026-05-01T00:00:00Z');
    assert.deepEqual(effectiveWindow({ startsAt: null, expiresAt }, cohort, now), {
      from: now,
      until: expiresAt,
    });
    const later = at('2026-09-01T00:00:00Z');
    assert.deepEqual(effectiveWindow({ startsAt: null, expiresAt: later }, cohort, now).until, cohort.endsAt);
    const open = { startsAt: cohort.startsAt, endsAt: null };
    assert.equal(effectiveWindow({ startsAt: null, expiresAt: null }, open, now).until, null);
  });

  it('names both instants in UTC and says the end is exclusive', () => {
    assert.equal(
      describeWindow(cohort.startsAt, cohort.endsAt),
      'from 2026-03-02T00:00:00.000Z until 2026-06-27T00:00:00.000Z, exclusive (UTC)',
    );
    assert.equal(describeWindow(cohort.startsAt, null), 'from 2026-03-02T00:00:00.000Z with no end (UTC)');
  });
});

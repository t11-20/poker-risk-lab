/**
 * The enrolments.mjs argument and date parsers, whose failures are silent, and the windows the CLI
 * refuses before it writes. Those cases use the dev database and remove their own rows.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { parseArgs, parseInstant } from './enrolments.mjs';

const CLI = fileURLToPath(new URL('./enrolments.mjs', import.meta.url));

function present(name) {
  const value = process.env[name];
  return value === undefined || value.trim() === '' ? undefined : value.trim();
}

// The CLI writes as the migrating identity. CI names that role on DATABASE_URL_ADMIN.
const WRITE_URL =
  present('DATABASE_URL_ADMIN') ?? present('DATABASE_MIGRATION_URL') ?? present('DATABASE_URL');
const CI = (() => {
  const raw = process.env.CI;
  return raw !== undefined && raw !== '' && raw !== 'false' && raw !== '0';
})();
const CLI_SKIP = WRITE_URL
  ? false
  : CI
    ? false
    : 'no DATABASE_URL_ADMIN, DATABASE_MIGRATION_URL or DATABASE_URL, so the enrolment CLI was not run';

if (CLI_SKIP !== false) {
  console.error(`SKIPPED: ${CLI_SKIP}`);
}

function runCli(args) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', NO_COLOR: '1', DATABASE_MIGRATION_URL: WRITE_URL },
  });
  return { code: result.status ?? 1, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

const BOUND = '(?:--(?:ends|starts|expires)|the end of cohort "[^"]+")';
const CLOSED_WINDOW = new RegExp(
  `(${BOUND}(?: and ${BOUND})?) (is|are) at or before (\\S+), so the window would run until (\\S+) \\(UTC\\), which is not later\\. Nothing was written\\.`,
  'u',
);
const PAST_WINDOW = new RegExp(
  `(${BOUND}(?: and ${BOUND})?) (ends|end) at (\\S+) \\(UTC\\), which is not after (\\S+)\\. Nothing was written\\.`,
  'u',
);

describe('the enrolment CLI window helpers', () => {
  it('does not export helpers nothing else imports (NEGATIVE CONTROL)', async () => {
    const cli = await import('./enrolments.mjs');
    for (const name of ['cohortPeriod', 'grantWindow', 'effectiveWindow', 'describeWindow']) {
      assert.equal(Object.hasOwn(cli, name), false, name);
    }
  });
});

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

  it('treats a bare -- as the separator pnpm forwards', () => {
    const args = ['grant', '--cohort', 'k', '--by', 'Ada', '--reference', 'PO-1', '--user', 'usr_a'];
    assert.deepEqual(parseArgs(['--', ...args]), parseArgs(args));
    assert.deepEqual(
      parseArgs(['grant', '--', '--cohort', 'k', '--by', 'Ada', '--reference', 'PO-1', '--user', 'usr_a']),
      parseArgs(args),
    );
    // A value of `--` is still refused. Only a bare separator is skipped.
    assert.throws(() => parseArgs(['grant', '--cohort', '--']), /Option --cohort needs a value/u);
    assert.throws(() => parseArgs(['grant', '--cohort=--']), /Option --cohort needs a value/u);
    assert.throws(() => parseArgs(['grant', '--cohort', '--', 'k']), /Option --cohort needs a value/u);
    assert.deepEqual(
      parseArgs(['grant', '--cohort=k', '--', '--by', 'Ada', '--reference', 'PO-1', '--user', 'usr_a']),
      parseArgs(args),
    );
  });

  it('prints help when --help follows the separator pnpm forwards', () => {
    // No connection string, so a parser bug that fell through into `run` cannot write.
    const result = spawnSync(process.execPath, [CLI, '--', '--help'], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', NO_COLOR: '1' },
    });
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    assert.equal(result.status, 0, output);
    assert.match(output, /Poker Risk Lab cohorts and entitlements/);
  });
});

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const FLAGS = new Set(['all', 'dry-run', 'skip-unknown', 'help']);

function shellWords(command) {
  const words = [];
  for (const match of command.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/gu)) {
    words.push(match[1] ?? match[2] ?? match[3]);
  }
  return words;
}

// Every `pnpm run enrolments …` in a file, with `\` continuations joined and a trailing `# note` dropped.
function documentedInvocations(relative) {
  const lines = readFileSync(join(REPO_ROOT, relative), 'utf8').split('\n');
  const found = [];
  for (let index = 0; index < lines.length; index += 1) {
    const at = lines[index].indexOf('pnpm run enrolments');
    if (at === -1) continue;
    let text = lines[index].slice(at);
    while (text.trimEnd().endsWith('\\')) {
      index += 1;
      text = `${text.trimEnd().slice(0, -1)} ${lines[index].replace(/^\s*#?\s*/u, '')}`;
    }
    text = text.split('`')[0].replace(/\s#\s.*$/u, '');
    found.push(shellWords(text).slice(3));
  }
  return found;
}

function argvFor(command, names) {
  return [command, ...names.flatMap((name) => (FLAGS.has(name) ? [`--${name}`] : [`--${name}`, 'x']))];
}

describe('the enrolment CLI refuses an option that belongs to another command', () => {
  it('refuses --ends on grant and suggests --expires (NEGATIVE CONTROL)', () => {
    // grant reads only --starts and --expires; an accepted --ends would leave the grant with no expiry.
    const argv = ['grant', '--cohort', 'k', '--by', 'Ada', '--reference', 'PO-1', '--ends', '2026-05-01'];
    assert.throws(
      () => parseArgs([...argv, '--user', 'usr_a']),
      /--ends is not an option of grant \(did you mean --expires\?\)/u,
    );
  });

  it('refuses --expires on cohort-create and suggests --ends (NEGATIVE CONTROL)', () => {
    assert.throws(
      () =>
        parseArgs(['cohort-create', '--key', 'k', '--name', 'K', '--starts', '2026-03-02', '--expires=x']),
      /--expires is not an option of cohort-create \(did you mean --ends\?\)/u,
    );
  });

  it('suggests only an option the command takes, and names what it does take', () => {
    assert.throws(() => parseArgs(['revoke', '--reference', 'PO-1']), /did you mean --reason\?/u);
    assert.throws(() => parseArgs(['grant', '--reason', 'r']), /did you mean --reference\?/u);
    assert.throws(() => parseArgs(['cohort-create', '--cohort', 'k']), /did you mean --key\?/u);
    assert.throws(() => parseArgs(['list', '--key', 'k']), /did you mean --cohort\?/u);
    assert.throws(
      () => parseArgs(['list', '--cohort', 'k', '--dry-run']),
      /^OperatorError: --dry-run is not an option of list\. list takes --cohort, --all\.$/u,
    );
    assert.throws(
      () => parseArgs(['cohorts', '--user', 'usr_a']),
      /--user is not an option of cohorts\. cohorts takes no options\./u,
    );
    assert.throws(() => parseArgs(['show', '--user', 'usr_a', '--all']), /--all is not an option of show\./u);
    // --cohort's counterpart --key is not a show option either, so no suggestion may name it.
    assert.throws(
      () => parseArgs(['show', '--user', 'usr_a', '--cohort', 'k']),
      (error) =>
        /--cohort is not an option of show/u.test(error.message) && !/did you mean/u.test(error.message),
    );
  });

  it('still lets --help through, and leaves an unknown command to its own refusal', () => {
    assert.equal(parseArgs(['grant', '--ends', 'x', '--help']).flags.has('help'), true);
    assert.equal(parseArgs(['grnat', '--ends', 'x']).command, 'grnat');
  });

  it('refuses before it looks for a database', () => {
    // No connection string, so a run that got past the parser would fail on that instead.
    const result = spawnSync(
      process.execPath,
      [CLI, 'grant', '--cohort', 'k', '--by', 'Ada', '--reference', 'PO-1', '--ends', '2026-05-01'],
      { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', NO_COLOR: '1' } },
    );
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    assert.equal(result.status, 1, output);
    assert.match(output, /--ends is not an option of grant \(did you mean --expires\?\)/u);
    assert.doesNotMatch(output, /DATABASE_MIGRATION_URL/u);
  });

  for (const [file, floor] of [
    ['docs/RUNBOOK.md', 5],
    ['docs/production/runbooks/seat-entitlement-refused.md', 7],
    ['.env.example', 2],
  ]) {
    it(`parses every documented invocation in ${file}`, () => {
      const invocations = documentedInvocations(file);
      assert.ok(invocations.length >= floor, `found ${invocations.length} invocations, expected ${floor}`);
      for (const argv of invocations) {
        assert.doesNotThrow(() => parseArgs(argv), argv.join(' '));
      }
    });
  }

  it('parses every option --help names against the command it names it for', () => {
    const result = spawnSync(process.execPath, [CLI, '--help'], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', NO_COLOR: '1' },
    });
    const usage = result.stdout.split('\n');
    const commands = ['cohorts', 'cohort-create', 'grant', 'revoke', 'list', 'show'];
    let checked = 0;
    for (const text of usage) {
      const command = /^ {2}([a-z-]+) /u.exec(text)?.[1];
      if (!commands.includes(command)) continue;
      const names = [...text.matchAll(/--([a-z-]+)/gu)].map((match) => match[1]);
      assert.doesNotThrow(() => parseArgs(argvFor(command, names)), text);
      checked += 1;
    }
    assert.equal(checked, commands.length, 'a command line is missing from --help');

    const header = usage.findIndex((text) => text.includes('Who to act on, for'));
    assert.notEqual(header, -1, 'the identifier options section moved');
    const shared = /for ([a-z/-]+):/u.exec(usage[header])[1].split('/');
    let options = 0;
    for (const text of usage.slice(header + 1)) {
      const name = /^ {4}--([a-z-]+)/u.exec(text)?.[1];
      if (name === undefined) break;
      const named = /\(([^)]*)\)/u
        .exec(text)?.[1]
        .match(/[a-z-]+/gu)
        .filter((word) => commands.includes(word));
      for (const command of named ?? shared) {
        assert.doesNotThrow(() => parseArgs(argvFor(command, [name])), `${command} ${text.trim()}`);
      }
      options += 1;
    }
    assert.ok(options >= 4, `read ${options} identifier options`);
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
    assert.equal(read('2026-06-26T17:00:00+05:30'), '2026-06-26T11:30:00.000Z');
    assert.equal(read('2026-06-26T17:00:00+00:59'), '2026-06-26T16:01:00.000Z');
  });

  it('refuses an offset whose minutes are over 59 even when Date accepts it (NEGATIVE CONTROL)', () => {
    // +13:60 totals fourteen hours, so the ±14:00 check allows it. This stub folds those
    // minutes into the hour; the parser has to refuse before it asks Date.
    const realDate = globalThis.Date;
    function lenientDate(...args) {
      if (args.length === 1 && typeof args[0] === 'string') {
        const rolled = args[0].replace(/([+-])(\d{2}):(\d{2})$/u, (_, sign, hours, minutes) => {
          const total = Number(hours) * 60 + Number(minutes);
          const rolledHours = String(Math.floor(total / 60)).padStart(2, '0');
          const rolledMinutes = String(total % 60).padStart(2, '0');
          return `${sign}${rolledHours}:${rolledMinutes}`;
        });
        return new realDate(rolled);
      }
      return new realDate(...args);
    }
    lenientDate.now = realDate.now.bind(realDate);
    lenientDate.parse = realDate.parse.bind(realDate);
    lenientDate.UTC = realDate.UTC.bind(realDate);
    lenientDate.prototype = realDate.prototype;
    globalThis.Date = lenientDate;
    try {
      for (const raw of [
        '2026-06-26T17:00:00+00:60',
        '2026-06-26T17:00:00-00:60',
        '2026-06-26T17:00:00+13:60',
      ]) {
        assert.throws(() => parseInstant(raw, '--expires'), /--expires ".*" is not a date this can read/u);
      }
    } finally {
      globalThis.Date = realDate;
    }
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
  // A plain end includes that UTC day only when the flag moves it to the next midnight.
  // Asserting that on parseInstant fails a parser that stores the midnight it was given.
  const start = (raw) => parseInstant(raw, '--starts');
  const end = (raw, what = '--ends') => parseInstant(raw, what, { endOfDay: true });

  it('ends a plain date at the next UTC midnight, and starts one at midnight (REGRESSION)', () => {
    assert.equal(start('2026-03-02').toISOString(), '2026-03-02T00:00:00.000Z');
    assert.equal(end('2026-06-26').toISOString(), '2026-06-27T00:00:00.000Z');
    assert.equal(end('2026-06-26', '--expires').toISOString(), '2026-06-27T00:00:00.000Z');
    assert.equal(end(' 2026-06-26 ').toISOString(), '2026-06-27T00:00:00.000Z');
  });

  it('takes an instant at its word, including one given as an end', () => {
    assert.equal(start('2026-03-02T09:00:00+01:00').toISOString(), '2026-03-02T08:00:00.000Z');
    assert.equal(end('2026-06-26T17:00:00Z').toISOString(), '2026-06-26T17:00:00.000Z');
    assert.equal(end('2026-06-26T17:00:00Z', '--expires').toISOString(), '2026-06-26T17:00:00.000Z');
  });

  it('refuses a bad end date with the meaning a good one would have had (NEGATIVE CONTROL)', () => {
    assert.throws(
      () => end('2026-06-31'),
      /--ends "2026-06-31" is not a date this can read.*next UTC midnight/u,
    );
    assert.throws(() => start('2026-02-30'), /--starts "2026-02-30" .*starts at UTC midnight/u);
  });

  it("seats the RUNBOOK example's class on its last day and not the day after (REGRESSION)", () => {
    // The worked example in §7.2 is what an operator copies, so it is read from the page itself.
    const runbook = readFileSync(new URL('../../../docs/RUNBOOK.md', import.meta.url), 'utf8');
    const example = /cohort-create [^\n]*\\\n\s*(--starts \S+ --ends \S+)/u.exec(runbook);
    assert.ok(example !== null, 'RUNBOOK.md no longer has a cohort-create example with --starts and --ends');
    const lastDay = example[1].split(' ')[3];
    const endsAt = end(lastDay);
    assert.ok(new Date(`${lastDay}T23:59:59.999Z`) < endsAt, `nobody is seated on the last day, ${lastDay}`);
    assert.equal(endsAt.getTime() - new Date(`${lastDay}T00:00:00Z`).getTime(), 24 * 60 * 60 * 1000);
  });
});

// Skipped per test rather than per suite, because Node leaves a skipped describe out of its totals.
describe('the enrolment CLI refuses a window that ends before it opens', { concurrency: 1 }, () => {
  let sql;
  const created = { keys: [], users: [] };
  const key = () => {
    const value = `nit-${randomBytes(4).toString('hex')}`;
    created.keys.push(value);
    return value;
  };

  before(() => {
    if (CLI_SKIP !== false) return;
    if (WRITE_URL === undefined) {
      throw new Error('CI has no database URL, so the enrolment CLI cannot be run');
    }
    sql = postgres(WRITE_URL, {
      max: 1,
      connect_timeout: 15,
      onnotice: () => {
        // Notices are the server's. This suite asserts on the CLI's own lines.
      },
    });
  });

  after(async () => {
    if (sql === undefined) return;
    try {
      if (created.users.length > 0) {
        await sql`delete from prl.users where id in ${sql(created.users)}`;
      }
      if (created.keys.length > 0) {
        const keys = created.keys;
        await sql`
          delete from prl.audit_log
           where detail->>'cohortKey' in ${sql(keys)}
              or detail->>'cohortId' in (select id from prl.cohorts where key in ${sql(keys)})
        `;
        await sql`delete from prl.enrolments where cohort_id in (select id from prl.cohorts where key in ${sql(keys)})`;
        await sql`delete from prl.cohorts where key in ${sql(keys)}`;
      }
    } finally {
      await sql.end({ timeout: 5 });
    }
  });

  async function makeUser() {
    const id = `usr_nit${randomBytes(6).toString('hex')}`;
    await sql`insert into prl.users (id, display_name, kind) values (${id}, ${'Nit probe'}, ${'guest'})`;
    created.users.push(id);
    return id;
  }

  async function cohortRow(cohortKey) {
    const rows = await sql`select starts_at, ends_at from prl.cohorts where key = ${cohortKey}`;
    return rows[0] ?? null;
  }

  function enrolmentRows(cohortKey) {
    return sql`
      select e.starts_at, e.expires_at
        from prl.enrolments e
        join prl.cohorts c on c.id = e.cohort_id
       where c.key = ${cohortKey}
    `;
  }

  function refusal(output) {
    const match = CLOSED_WINDOW.exec(output);
    assert.ok(match, output);
    const [, bounds, verb, from, until] = match;
    assert.equal(verb, bounds.includes(' and ') ? 'are' : 'is');
    assert.ok(new Date(until) <= new Date(from), `${until} is after ${from}`);
    return { bounds, from, until };
  }

  function pastRefusal(output) {
    const match = PAST_WINDOW.exec(output);
    assert.ok(match, output);
    const [, bounds, verb, until, now] = match;
    assert.equal(verb, bounds.includes(' and ') ? 'end' : 'ends');
    assert.ok(new Date(until) <= new Date(now), `${until} is after ${now}`);
    return { bounds, until, now };
  }

  it('cohort-create --dry-run writes no cohort (NEGATIVE CONTROL)', { skip: CLI_SKIP }, async () => {
    const cohortKey = key();
    const run = runCli([
      'cohort-create',
      '--key',
      cohortKey,
      '--name',
      'Nit probe',
      '--starts',
      '2099-03-01',
      '--ends',
      '2099-06-25',
      '--dry-run',
    ]);
    assert.equal(run.code, 0, run.output);
    assert.match(
      run.output,
      /from 2099-03-01T00:00:00\.000Z until 2099-06-26T00:00:00\.000Z, exclusive \(UTC\)/u,
    );
    assert.equal(await cohortRow(cohortKey), null);
    assert.match(run.output, new RegExp(`would create cohort "${cohortKey}" \\(Nit probe\\)`, 'u'));
    assert.match(run.output, /--dry-run: nothing was written/u);

    const pastKey = key();
    const past = runCli([
      'cohort-create',
      '--key',
      pastKey,
      '--name',
      'Nit probe',
      '--starts',
      '2020-01-01T00:00:00Z',
      '--ends',
      '2020-01-03T00:00:00Z',
      '--dry-run',
    ]);
    assert.equal(past.code, 0, past.output);
    assert.match(past.output, /this cohort has already ended at 2020-01-03T00:00:00\.000Z \(UTC\)/u);
    assert.equal(await cohortRow(pastKey), null);
  });

  it('cohort-create refuses a key that exists, dry run included, and writes nothing (NEGATIVE CONTROL)', {
    skip: CLI_SKIP,
  }, async () => {
    const cohortKey = key();
    const args = ['cohort-create', '--key', cohortKey, '--name', 'Nit probe', '--starts', '2099-03-01'];
    const first = runCli(args);
    assert.equal(first.code, 0, first.output);
    const before = await cohortRow(cohortKey);
    for (const extra of [['--dry-run'], []]) {
      const again = runCli([...args.slice(0, 4), 'Nit probe renamed', ...args.slice(5), ...extra]);
      assert.notEqual(again.code, 0, again.output);
      assert.match(again.output, new RegExp(`A cohort with key "${cohortKey}" already exists`, 'u'));
      assert.doesNotMatch(again.output, /would create cohort/u);
    }
    assert.deepEqual(await cohortRow(cohortKey), before);
  });

  it('still writes a plain end as the next UTC midnight, and a later expiry inside it', {
    skip: CLI_SKIP,
  }, async () => {
    const cohortKey = key();
    const createdCohort = runCli([
      'cohort-create',
      '--key',
      cohortKey,
      '--name',
      'Nit probe',
      '--starts',
      '2099-03-01',
      '--ends',
      '2099-06-25',
    ]);
    assert.equal(createdCohort.code, 0, createdCohort.output);
    assert.match(
      createdCohort.output,
      /from 2099-03-01T00:00:00\.000Z until 2099-06-26T00:00:00\.000Z, exclusive \(UTC\)/u,
    );
    const cohort = await cohortRow(cohortKey);
    assert.equal(cohort?.ends_at.toISOString(), '2099-06-26T00:00:00.000Z');

    const user = await makeUser();
    const dry = runCli([
      'grant',
      '--cohort',
      cohortKey,
      '--by',
      'N. Probe',
      '--reference',
      'PO-nit',
      '--expires',
      '2099-04-01',
      '--user',
      user,
      '--dry-run',
    ]);
    assert.equal(dry.code, 0, dry.output);
    assert.match(dry.output, /until 2099-04-02T00:00:00\.000Z, exclusive \(UTC\)/u);
    assert.match(dry.output, /--dry-run: nothing was written/u);
    assert.equal((await enrolmentRows(cohortKey)).length, 0);

    const granted = runCli([
      'grant',
      '--cohort',
      cohortKey,
      '--by',
      'N. Probe',
      '--reference',
      'PO-nit',
      '--expires',
      '2099-04-01',
      '--user',
      user,
    ]);
    assert.equal(granted.code, 0, granted.output);
    const rows = await enrolmentRows(cohortKey);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].expires_at.toISOString(), '2099-04-02T00:00:00.000Z');
  });

  it('refuses an --ends that is not after --starts, and writes no cohort (NEGATIVE CONTROL)', {
    skip: CLI_SKIP,
  }, async () => {
    const cohortKey = key();
    const run = runCli([
      'cohort-create',
      '--key',
      cohortKey,
      '--name',
      'Nit probe',
      '--starts',
      '2099-06-26T12:00:00Z',
      '--ends',
      '2099-06-26T11:00:00Z',
    ]);
    assert.equal(run.code, 1, run.output);
    const window = refusal(run.output);
    assert.equal(window.bounds, '--ends');
    assert.equal(window.from, '2099-06-26T12:00:00.000Z');
    assert.equal(window.until, '2099-06-26T11:00:00.000Z');
    assert.equal(await cohortRow(cohortKey), null);
  });

  it('refuses a grant whose --expires is already past, including --dry-run (NEGATIVE CONTROL)', {
    skip: CLI_SKIP,
  }, async () => {
    const cohortKey = key();
    const createdCohort = runCli([
      'cohort-create',
      '--key',
      cohortKey,
      '--name',
      'Nit probe',
      '--starts',
      '2099-03-01T00:00:00Z',
      '--ends',
      '2099-06-26T00:00:00Z',
    ]);
    assert.equal(createdCohort.code, 0, createdCohort.output);
    const user = await makeUser();
    const args = [
      'grant',
      '--cohort',
      cohortKey,
      '--by',
      'N. Probe',
      '--reference',
      'PO-nit',
      '--expires',
      '2020-01-02T00:00:00Z',
      '--user',
      user,
    ];

    for (const extra of [['--dry-run'], []]) {
      const run = runCli([...args, ...extra]);
      assert.equal(run.code, 1, run.output);
      const window = refusal(run.output);
      assert.equal(window.bounds, '--expires');
      assert.equal(window.from, '2099-03-01T00:00:00.000Z');
      assert.equal(window.until, '2020-01-02T00:00:00.000Z');
      assert.doesNotMatch(run.output, /--dry-run: nothing was written/u);
      assert.equal((await enrolmentRows(cohortKey)).length, 0);
    }
  });

  it('refuses a grant into a cohort that has already ended, including --dry-run (NEGATIVE CONTROL)', {
    skip: CLI_SKIP,
  }, async () => {
    const cohortKey = key();
    const createdCohort = runCli([
      'cohort-create',
      '--key',
      cohortKey,
      '--name',
      'Nit probe',
      '--starts',
      '2020-01-01T00:00:00Z',
      '--ends',
      '2020-01-03T00:00:00Z',
    ]);
    assert.equal(createdCohort.code, 0, createdCohort.output);
    const user = await makeUser();
    const args = [
      'grant',
      '--cohort',
      cohortKey,
      '--by',
      'N. Probe',
      '--reference',
      'PO-nit',
      '--user',
      user,
    ];

    for (const extra of [['--dry-run'], []]) {
      const run = runCli([...args, ...extra]);
      assert.equal(run.code, 1, run.output);
      const window = refusal(run.output);
      assert.equal(window.bounds, `the end of cohort "${cohortKey}"`);
      assert.equal(window.until, '2020-01-03T00:00:00.000Z');
      assert.doesNotMatch(run.output, /--dry-run: nothing was written/u);
      assert.equal((await enrolmentRows(cohortKey)).length, 0);
    }
  });

  it('names both ends when --expires and the cohort end are the same past instant', {
    skip: CLI_SKIP,
  }, async () => {
    const cohortKey = key();
    const createdCohort = runCli([
      'cohort-create',
      '--key',
      cohortKey,
      '--name',
      'Nit probe',
      '--starts',
      '2020-01-01T00:00:00Z',
      '--ends',
      '2020-01-03T00:00:00Z',
    ]);
    assert.equal(createdCohort.code, 0, createdCohort.output);
    const user = await makeUser();
    const run = runCli([
      'grant',
      '--cohort',
      cohortKey,
      '--by',
      'N. Probe',
      '--reference',
      'PO-nit',
      '--expires',
      '2020-01-03T00:00:00Z',
      '--user',
      user,
      '--dry-run',
    ]);
    assert.equal(run.code, 1, run.output);
    const window = refusal(run.output);
    assert.equal(window.bounds, `--expires and the end of cohort "${cohortKey}"`);
    assert.equal(window.until, '2020-01-03T00:00:00.000Z');
    assert.equal((await enrolmentRows(cohortKey)).length, 0);
  });

  it('names --starts when it is after the cohort end (NEGATIVE CONTROL)', { skip: CLI_SKIP }, async () => {
    const cohortKey = key();
    const createdCohort = runCli([
      'cohort-create',
      '--key',
      cohortKey,
      '--name',
      'Nit probe',
      '--starts',
      '2099-03-01T00:00:00Z',
      '--ends',
      '2099-06-26T00:00:00Z',
    ]);
    assert.equal(createdCohort.code, 0, createdCohort.output);
    assert.doesNotMatch(createdCohort.output, /already ended/u);
    const user = await makeUser();
    const args = [
      'grant',
      '--cohort',
      cohortKey,
      '--by',
      'N. Probe',
      '--reference',
      'PO-nit',
      '--starts',
      '2099-07-01T00:00:00Z',
      '--user',
      user,
    ];

    for (const extra of [['--dry-run'], []]) {
      const run = runCli([...args, ...extra]);
      assert.equal(run.code, 1, run.output);
      const window = refusal(run.output);
      assert.equal(window.bounds, '--starts');
      assert.equal(window.from, '2099-07-01T00:00:00.000Z');
      assert.equal(window.until, '2099-06-26T00:00:00.000Z');
      assert.doesNotMatch(run.output, /already ended|the end of cohort/u);
      assert.equal((await enrolmentRows(cohortKey)).length, 0);
    }
  });

  it('refuses an ordered window whose end is already past, including --dry-run (NEGATIVE CONTROL)', {
    skip: CLI_SKIP,
  }, async () => {
    const cohortKey = key();
    const createdCohort = runCli([
      'cohort-create',
      '--key',
      cohortKey,
      '--name',
      'Nit probe',
      '--starts',
      '2020-01-01T00:00:00Z',
      '--ends',
      '2099-01-01T00:00:00Z',
    ]);
    assert.equal(createdCohort.code, 0, createdCohort.output);
    const user = await makeUser();
    const args = [
      'grant',
      '--cohort',
      cohortKey,
      '--by',
      'N. Probe',
      '--reference',
      'PO-nit',
      '--starts',
      '2020-02-01T00:00:00Z',
      '--expires',
      '2020-06-01T00:00:00Z',
      '--user',
      user,
    ];

    for (const extra of [['--dry-run'], []]) {
      const run = runCli([...args, ...extra]);
      assert.equal(run.code, 1, run.output);
      const window = pastRefusal(run.output);
      assert.equal(window.bounds, '--expires');
      assert.equal(window.until, '2020-06-01T00:00:00.000Z');
      assert.doesNotMatch(run.output, /--dry-run: nothing was written/u);
      assert.equal((await enrolmentRows(cohortKey)).length, 0);
    }
  });

  it('refuses a past --starts into a cohort that has already ended (NEGATIVE CONTROL)', {
    skip: CLI_SKIP,
  }, async () => {
    const cohortKey = key();
    const createdCohort = runCli([
      'cohort-create',
      '--key',
      cohortKey,
      '--name',
      'Nit probe',
      '--starts',
      '2020-01-01T00:00:00Z',
      '--ends',
      '2020-01-03T00:00:00Z',
    ]);
    assert.equal(createdCohort.code, 0, createdCohort.output);
    assert.match(createdCohort.output, /this cohort has already ended at 2020-01-03T00:00:00\.000Z \(UTC\)/u);
    const user = await makeUser();
    const args = [
      'grant',
      '--cohort',
      cohortKey,
      '--by',
      'N. Probe',
      '--reference',
      'PO-nit',
      '--starts',
      '2020-01-01T00:00:00Z',
      '--user',
      user,
    ];

    for (const extra of [['--dry-run'], []]) {
      const run = runCli([...args, ...extra]);
      assert.equal(run.code, 1, run.output);
      const window = pastRefusal(run.output);
      assert.equal(window.bounds, `the end of cohort "${cohortKey}"`);
      assert.equal(window.until, '2020-01-03T00:00:00.000Z');
      assert.doesNotMatch(run.output, /--dry-run: nothing was written/u);
      assert.equal((await enrolmentRows(cohortKey)).length, 0);
    }
  });

  it('stores an instant at the instant named, and leaves an absent end absent (REGRESSION)', {
    skip: CLI_SKIP,
  }, async () => {
    const cohortKey = key();
    const run = runCli([
      'cohort-create',
      '--key',
      cohortKey,
      '--name',
      'Nit probe',
      '--starts',
      '2099-03-02T09:00:00+01:00',
      '--ends',
      '2099-06-26T17:00:00Z',
    ]);
    assert.equal(run.code, 0, run.output);
    assert.match(
      run.output,
      /from 2099-03-02T08:00:00\.000Z until 2099-06-26T17:00:00\.000Z, exclusive \(UTC\)/u,
    );
    const cohort = await cohortRow(cohortKey);
    assert.equal(cohort?.starts_at.toISOString(), '2099-03-02T08:00:00.000Z');
    assert.equal(cohort?.ends_at.toISOString(), '2099-06-26T17:00:00.000Z');

    const openKey = key();
    const open = runCli(['cohort-create', '--key', openKey, '--name', 'Nit probe', '--starts', '2099-03-01']);
    assert.equal(open.code, 0, open.output);
    assert.match(open.output, /from 2099-03-01T00:00:00\.000Z with no end \(UTC\)/u);
    assert.equal((await cohortRow(openKey))?.ends_at, null);
  });

  it('prints the later start and the earlier end, the same intersection the table uses (REGRESSION)', {
    skip: CLI_SKIP,
  }, async () => {
    const cohortKey = key();
    const createdCohort = runCli([
      'cohort-create',
      '--key',
      cohortKey,
      '--name',
      'Nit probe',
      '--starts',
      '2099-03-01T00:00:00Z',
      '--ends',
      '2099-06-26T00:00:00Z',
    ]);
    assert.equal(createdCohort.code, 0, createdCohort.output);
    const user = await makeUser();
    const laterStart = runCli([
      'grant',
      '--cohort',
      cohortKey,
      '--by',
      'N. Probe',
      '--reference',
      'PO-nit',
      '--starts',
      '2099-04-01T00:00:00Z',
      '--expires',
      '2099-12-01T00:00:00Z',
      '--user',
      user,
      '--dry-run',
    ]);
    assert.equal(laterStart.code, 0, laterStart.output);
    assert.match(
      laterStart.output,
      /from 2099-04-01T00:00:00\.000Z until 2099-06-26T00:00:00\.000Z, exclusive \(UTC\)/u,
    );
    assert.equal((await enrolmentRows(cohortKey)).length, 0);

    // The CLI stamps with the database now(), whose clock can run apart from this one (Postgres in a VM).
    const dbNow = async () => (await sql`select clock_timestamp() as at`)[0].at.getTime();
    const started = await dbNow();
    const openKey = key();
    const open = runCli([
      'cohort-create',
      '--key',
      openKey,
      '--name',
      'Nit probe',
      '--starts',
      '2020-01-01T00:00:00Z',
    ]);
    assert.equal(open.code, 0, open.output);
    const second = await makeUser();
    const fromNow = runCli([
      'grant',
      '--cohort',
      openKey,
      '--by',
      'N. Probe',
      '--reference',
      'PO-nit',
      '--expires',
      '2099-06-01T00:00:00Z',
      '--user',
      second,
      '--dry-run',
    ]);
    assert.equal(fromNow.code, 0, fromNow.output);
    const printed = /from (\S+) until 2099-06-01T00:00:00\.000Z, exclusive \(UTC\)/u.exec(fromNow.output);
    assert.ok(printed, fromNow.output);
    const from = new Date(printed[1]).getTime();
    const finished = await dbNow();
    assert.ok(from >= started && from <= finished, `${printed[1]} is not when the grant was read`);
  });

  it("writes the RUNBOOK example's last day as the following UTC midnight (REGRESSION)", {
    skip: CLI_SKIP,
  }, async () => {
    const runbook = readFileSync(new URL('../../../docs/RUNBOOK.md', import.meta.url), 'utf8');
    const example = /cohort-create [^\n]*\\\n\s*--starts (\S+) --ends (\S+)/u.exec(runbook);
    assert.ok(example !== null, 'RUNBOOK.md no longer has a cohort-create example with --starts and --ends');
    const [, starts, lastDay] = example;
    const cohortKey = key();
    const run = runCli([
      'cohort-create',
      '--key',
      cohortKey,
      '--name',
      'Nit probe',
      '--starts',
      starts,
      '--ends',
      lastDay,
    ]);
    assert.equal(run.code, 0, run.output);
    const expected = new Date(Date.parse(`${lastDay}T00:00:00Z`) + 24 * 60 * 60 * 1000).toISOString();
    assert.match(
      run.output,
      new RegExp(`until ${expected.replaceAll('.', '\\.')}, exclusive \\(UTC\\)`, 'u'),
    );
    const cohort = await cohortRow(cohortKey);
    assert.equal(cohort?.ends_at.toISOString(), expected);
    assert.ok(new Date(`${lastDay}T23:59:59.999Z`) < cohort.ends_at);
  });
});

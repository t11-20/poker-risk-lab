#!/usr/bin/env node

/**
 * Operator CLI for cohorts and entitlements, and the only way an enrolment is written.
 *
 * There is deliberately no HTTP admin API. The product has no admin role, a route is permanent
 * surface for a rare operation, and 0006 grants `prl_app` SELECT only on both tables, so the request
 * path cannot enrol, extend or un-revoke anybody. A future route starts by designing authorisation.
 * All SQL lives in `src/repositories/enrolments.ts`, so this tool and the API cannot disagree.
 * Writes need `DATABASE_MIGRATION_URL`. Every printed line is redacted.
 */

import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import * as enrolments from '../src/repositories/enrolments.ts';

const COMMANDS = ['cohorts', 'cohort-create', 'grant', 'revoke', 'list', 'show'];

// Copied from migrate.mjs on purpose, so both tools format and redact the same way.

const NO_COLOR = process.env.NO_COLOR !== undefined || !process.stdout.isTTY;
const paint = (code, text) => (NO_COLOR ? text : `\x1b[${code}m${text}\x1b[0m`);
const red = (text) => paint('31', text);
const green = (text) => paint('32', text);
const yellow = (text) => paint('33', text);
const dim = (text) => paint('2', text);
const bold = (text) => paint('1', text);

function redact(value) {
  return String(value ?? '')
    .replace(/\b(?:postgres|postgresql):\/\/\S*/gi, 'postgres://[redacted]')
    .replace(/\bpassword=[^\s&;'"]*/gi, 'password=[redacted]');
}

const line = (text = '') => console.log(redact(text));
const note = (text) => line(`${dim('  ·')} ${text}`);
const ok = (text) => line(`${green('  ✓')} ${text}`);
const warn = (text) => line(`${yellow('  !')} ${text}`);

class OperatorError extends Error {
  name = 'OperatorError';
}

/**
 * Operator sentences for constraint violations. Not in `VIOLATION_CODES` in `repositories/sql.ts`,
 * which maps constraints to HTTP wire codes, and these have no wire.
 */
const CONSTRAINT_HELP = {
  enrolments_expiry_after_start:
    '--expires is not after the start of the enrolment. An expiry already in the past is the ' +
    'usual cause: the enrolment starts now unless --starts says otherwise.',
  enrolments_granted_by_shape: '--by must be 2 to 128 characters with no surrounding whitespace.',
  enrolments_reference_shape: '--reference must be 1 to 200 characters with no surrounding whitespace.',
  enrolments_revoked_reason_shape: '--reason must be 1 to 200 characters with no surrounding whitespace.',
  cohorts_key_shape: '--key must be 3 to 64 lowercase characters, digits and single hyphens.',
  cohorts_name_shape: '--name must be 2 to 120 characters with no surrounding whitespace.',
  cohorts_period_ordered: '--ends must be after --starts.',
  cohorts_key_key: '--key is already taken by another cohort. `cohorts` lists them.',
};

// With only `DATABASE_URL`, reads work and a grant fails with `permission denied`. That is intended.
function databaseUrl() {
  const migrationUrl = process.env.DATABASE_MIGRATION_URL;
  if (typeof migrationUrl === 'string' && migrationUrl.trim() !== '') return migrationUrl;

  const url = process.env.DATABASE_URL;
  if (typeof url !== 'string' || url.trim() === '') {
    throw new OperatorError(
      [
        'Neither DATABASE_MIGRATION_URL nor DATABASE_URL is set, so there is no database to reach.',
        '',
        'Point one at the database with a libpq URL of the form',
        '  <postgres|postgresql>://<user>:<password>@<host>:5432/<database>',
        '',
        'either exported in your shell or as a line in .env at the repo root. Writing an enrolment',
        'needs the MIGRATING identity: prl_app holds SELECT and nothing else on prl.enrolments, on',
        'purpose, so that no request path can grant anybody anything.',
      ].join('\n'),
    );
  }
  return url;
}

function connect(url) {
  return postgres(url, {
    max: 1,
    connect_timeout: 15,
    connection: { application_name: 'prl-enrolments' },
    onnotice: (notice) => {
      const message = notice?.message;
      if (typeof message === 'string' && message !== '') note(`postgres: ${message}`);
    },
  });
}

const VALUE_OPTIONS = new Set([
  'cohort',
  'key',
  'name',
  'starts',
  'ends',
  'expires',
  'by',
  'reference',
  'reason',
  'user',
  'file',
]);
const FLAG_OPTIONS = new Set(['all', 'dry-run', 'skip-unknown', 'help']);

/** Reads one `--name` or `--name=value` at `index`, and returns the index of the last token it used. */
function readOption(argv, index, options) {
  const body = argv[index].slice(2);
  const equals = body.indexOf('=');
  const name = equals === -1 ? body : body.slice(0, equals);
  if (FLAG_OPTIONS.has(name)) {
    if (equals !== -1) throw new OperatorError(`Option --${name} takes no value.`);
    options.flags.add(name);
    return index;
  }
  if (!VALUE_OPTIONS.has(name)) throw new OperatorError(`Unknown option "--${name}". Try --help.`);
  const value = equals === -1 ? argv[index + 1] : body.slice(equals + 1);
  if (value === undefined || value.startsWith('--')) {
    throw new OperatorError(`Option --${name} needs a value.`);
  }
  if (name === 'user') options.users.push(value);
  else options.values.set(name, value);
  return equals === -1 ? index + 1 : index;
}

// What each command reads. An option another command reads would otherwise be dropped silently.
const COMMAND_OPTIONS = {
  cohorts: [],
  'cohort-create': ['key', 'name', 'starts', 'ends', 'dry-run'],
  grant: ['cohort', 'by', 'reference', 'starts', 'expires', 'user', 'file', 'skip-unknown', 'dry-run'],
  revoke: ['cohort', 'by', 'reason', 'user', 'file', 'skip-unknown', 'dry-run'],
  list: ['cohort', 'all'],
  show: ['user', 'file', 'skip-unknown', 'dry-run'],
};
const COUNTERPARTS = {
  ends: 'expires',
  expires: 'ends',
  key: 'cohort',
  cohort: 'key',
  reason: 'reference',
  reference: 'reason',
};

function refuseForeignOptions(options) {
  const allowed = COMMAND_OPTIONS[options.command];
  // --help wins, so asking for usage is never refused.
  if (allowed === undefined || options.flags.has('help')) return;
  const given = [...options.values.keys(), ...options.flags, ...(options.users.length > 0 ? ['user'] : [])];
  for (const name of given) {
    if (allowed.includes(name)) continue;
    const counterpart = COUNTERPARTS[name];
    const hint = allowed.includes(counterpart) ? ` (did you mean --${counterpart}?)` : '';
    const takes =
      allowed.length === 0 ? 'takes no options' : `takes ${allowed.map((o) => `--${o}`).join(', ')}`;
    throw new OperatorError(
      `--${name} is not an option of ${options.command}${hint}. ${options.command} ${takes}.`,
    );
  }
}

// Unknown options are refused, so a typo like `--refernce` cannot write rows with no reference.
export function parseArgs(argv) {
  const options = { command: null, users: [], flags: new Set(), values: new Map() };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    // `pnpm run enrolments -- …` forwards this. A `--` after a value option is read as its value instead.
    if (arg === '--') continue;
    if (arg === '-h') {
      options.flags.add('help');
    } else if (arg.startsWith('--')) {
      index = readOption(argv, index, options);
    } else if (options.command === null) {
      options.command = arg;
    } else {
      throw new OperatorError(`Unexpected argument "${arg}". One command at a time.`);
    }
  }
  refuseForeignOptions(options);
  return options;
}

function required(options, name, why) {
  const value = options.values.get(name);
  if (value === undefined || value.trim() === '') {
    throw new OperatorError(`--${name} is required: ${why}`);
  }
  return value.trim();
}

const PLAIN_DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;
const ZONED_INSTANT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(?:Z|([+-])(\d{2}):(\d{2}))$/u;
// `new Date` accepts +23:59. That is not a civil offset (-12:00 through +14:00) and it shifts
// the stored instant by nearly a day.
const OFFSET_MINUTES_MIN = -12 * 60;
const OFFSET_MINUTES_MAX = 14 * 60;

function isCalendarDay(year, month, day) {
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return days !== undefined && day >= 1 && day <= days;
}

const inRange = (text, max) => text === undefined || Number(text) <= max;

function offsetAllowed(sign, hours, minutes) {
  if (sign === undefined) return true;
  // Sixty minutes is still inside ±14 hours, so the total below would allow it. Date rejects
  // that field today; an engine that folded it into the hour would store a different instant.
  if (!inRange(minutes, 59)) return false;
  const magnitude = Number(hours) * 60 + Number(minutes);
  const signed = sign === '-' ? -magnitude : magnitude;
  return signed >= OFFSET_MINUTES_MIN && signed <= OFFSET_MINUTES_MAX;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * `new Date` alone rolls 2026-02-30 into March, reads a zone-less time in the operator's own zone and
 * accepts "1", each written as a real date. An `Invalid Date` reaches the column as NULL: no end.
 *
 * An end is exclusive, so a plain date given as one means the whole of that UTC day: `--ends
 * 2026-06-26` for a class whose last day is Friday 26 June must still seat people on that Friday.
 */
export function parseInstant(raw, what, { endOfDay = false } = {}) {
  const text = raw.trim();
  const date = PLAIN_DATE.exec(text);
  const instant = date === null ? ZONED_INSTANT.exec(text) : null;
  const fields = date ?? instant;
  const valid =
    fields !== null &&
    isCalendarDay(Number(fields[1]), Number(fields[2]), Number(fields[3])) &&
    (instant === null ||
      (inRange(instant[4], 23) &&
        inRange(instant[5], 59) &&
        inRange(instant[6], 59) &&
        offsetAllowed(instant[7], instant[8], instant[9])));
  const value = valid ? new Date(date === null ? text : `${text}T00:00:00Z`) : null;
  if (value === null || Number.isNaN(value.getTime())) {
    const plain = endOfDay
      ? 'which includes the whole of that UTC day, so it ends at the next UTC midnight'
      : 'which starts at UTC midnight';
    throw new OperatorError(
      `${what} "${raw}" is not a date this can read. Use a plain date (2026-06-26), ${plain}, or an ` +
        'ISO instant with a zone (2026-06-26T17:00:00Z or 2026-06-26T17:00:00+02:00).',
    );
  }
  return date !== null && endOfDay ? new Date(value.getTime() + DAY_MS) : value;
}

const optionalInstant = (options, name, edge) => {
  const raw = options.values.get(name);
  return raw === undefined ? null : parseInstant(raw, `--${name}`, edge);
};

function cohortPeriod(options) {
  return {
    startsAt: parseInstant(required(options, 'starts', 'when the class begins'), '--starts'),
    endsAt: optionalInstant(options, 'ends', { endOfDay: true }),
  };
}

function grantWindow(options) {
  return {
    startsAt: optionalInstant(options, 'starts'),
    expiresAt: optionalInstant(options, 'expires', { endOfDay: true }),
  };
}

// Mirrors `greatest`/`least` in `repositories/enrolments.ts`, where NULL means unbounded.
function effectiveWindow({ startsAt, expiresAt }, cohort, now) {
  const from = startsAt ?? now;
  const ends = [expiresAt, cohort.endsAt].filter((end) => end !== null);
  return {
    from: from > cohort.startsAt ? from : cohort.startsAt,
    until: ends.length === 0 ? null : new Date(Math.min(...ends.map((end) => end.getTime()))),
  };
}

function describeWindow(from, until) {
  const end = until === null ? 'with no end' : `until ${until.toISOString()}, exclusive`;
  return `from ${from.toISOString()} ${end} (UTC)`;
}

// An end that is not strictly later fails a check constraint, or the row is stored and the
// intersection never entitles anyone. Either way the write must not happen.
function refuseClosedWindow(from, until, bounds) {
  if (until === null || until > from) return;
  const named = bounds === '' ? 'the end' : bounds;
  const verb = named.includes(' and ') ? 'are' : 'is';
  throw new OperatorError(
    `${named} ${verb} at or before ${from.toISOString()}, so the window would run until ` +
      `${until.toISOString()} (UTC), which is not later. Nothing was written.`,
  );
}

// Name every end already at or before the open. A --starts at or after the cohort end is
// that bound: naming the cohort end instead reads as a class that has already finished.
function closingBounds(startsAt, expiresAt, cohort, from) {
  const bounds = [];
  if (expiresAt !== null && expiresAt <= from) bounds.push('--expires');
  if (cohort.endsAt !== null && cohort.endsAt <= from) {
    if (startsAt !== null && startsAt >= cohort.endsAt) bounds.push('--starts');
    else bounds.push(`the end of cohort "${cohort.key}"`);
  }
  return bounds.join(' and ');
}

// An ordered window that already ended never entitles anyone, and grant would still
// report success. The refusal names that end so the operator can see which instant.
function refuseWindowAlreadyOver(until, now, bounds) {
  if (until === null || until > now) return;
  const named = bounds === '' ? 'the window' : bounds;
  const verb = named.includes(' and ') ? 'end' : 'ends';
  throw new OperatorError(
    `${named} ${verb} at ${until.toISOString()} (UTC), which is not after ${now.toISOString()}. ` +
      'Nothing was written.',
  );
}

function endedBounds(expiresAt, cohort, until, now) {
  const bounds = [];
  if (expiresAt !== null && expiresAt <= now && expiresAt.getTime() === until.getTime()) {
    bounds.push('--expires');
  }
  if (cohort.endsAt !== null && cohort.endsAt <= now && cohort.endsAt.getTime() === until.getTime()) {
    bounds.push(`the end of cohort "${cohort.key}"`);
  }
  return bounds.join(' and ');
}

async function identifiersFor(options) {
  const collected = [...options.users];
  const file = options.values.get('file');
  if (file !== undefined) {
    const text = file === '-' ? await readStdin() : await readFile(file, 'utf8');
    for (const raw of text.split('\n')) {
      const trimmed = raw.split('#')[0].trim();
      if (trimmed !== '') collected.push(trimmed);
    }
  }
  if (collected.length === 0) {
    throw new OperatorError(
      'No identifiers. Pass --user <id> (repeatable), --file <path> with one per line, or --file - ' +
        'to read them from standard input.',
    );
  }
  return [...new Set(collected)];
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * An identifier is a `usr_` id or an OIDC subject. A subject is unique only within its issuer, so
 * one matching two accounts is refused rather than guessed.
 */
async function resolveIdentifiers(sql, identifiers) {
  const rows = await sql`
    select id, display_name, kind, oidc_issuer, oidc_subject
      from prl.users
     where id = any(${identifiers}::text[])
        or oidc_subject = any(${identifiers}::text[])
  `;
  const byId = new Map(rows.map((row) => [row.id, row]));
  const bySubject = new Map();
  for (const row of rows) {
    if (row.oidc_subject === null) continue;
    const existing = bySubject.get(row.oidc_subject) ?? [];
    existing.push(row);
    bySubject.set(row.oidc_subject, existing);
  }

  const resolved = [];
  const unknown = [];
  const ambiguous = [];
  for (const identifier of identifiers) {
    const direct = byId.get(identifier);
    if (direct !== undefined) {
      resolved.push({ identifier, user: direct });
      continue;
    }
    const candidates = bySubject.get(identifier) ?? [];
    if (candidates.length === 1) {
      resolved.push({ identifier, user: candidates[0] });
      continue;
    }
    if (candidates.length > 1) {
      ambiguous.push({ identifier, candidates });
      continue;
    }
    unknown.push(identifier);
  }
  return { resolved, unknown, ambiguous };
}

// Ambiguity always stops the run. An unknown identifier stops it unless `--skip-unknown` is set.
function refuseUnresolved(options, resolution) {
  for (const { identifier, candidates } of resolution.ambiguous) {
    warn(`"${identifier}" names ${candidates.length} accounts: ${candidates.map((c) => c.id).join(', ')}`);
  }
  if (resolution.ambiguous.length > 0) {
    throw new OperatorError(
      `${resolution.ambiguous.length} identifier(s) name more than one account. An OIDC subject is ` +
        'unique only within its issuer. Use the usr_ id shown above for the person you mean.',
    );
  }
  if (resolution.unknown.length === 0) return;
  for (const identifier of resolution.unknown) warn(`no account matches "${identifier}"`);
  if (!options.flags.has('skip-unknown')) {
    throw new OperatorError(
      `${resolution.unknown.length} identifier(s) match no account, so nothing has been written. ` +
        'An identifier is a usr_ id or an OIDC subject; somebody who has never signed in has ' +
        'neither. Fix the list, or re-run with --skip-unknown to enrol the rest and be told again ' +
        'which ones were left out.',
    );
  }
  note(`--skip-unknown: continuing without ${resolution.unknown.length} identifier(s)`);
}

const iso = (value) => (value === null || value === undefined ? '—' : value.toISOString());

function describeEnrolment(record) {
  const who = record.displayName === null ? record.userId : `${record.displayName} (${record.userId})`;
  const state =
    record.revokedAt !== null
      ? red(`revoked ${iso(record.revokedAt)} by ${record.revokedBy}: ${record.revokedReason}`)
      : record.entitledNow
        ? green(`entitled until ${iso(record.effectiveUntil)}`)
        : yellow(`not entitled (window ${iso(record.effectiveFrom)} .. ${iso(record.effectiveUntil)})`);
  return `  ${who}\n      ${state}\n      ${dim(
    `granted ${iso(record.grantedAt)} by ${record.grantedBy}, reference ${record.reference}`,
  )}`;
}

function describeCohort(cohort) {
  const ends = cohort.endsAt === null ? 'no scheduled end' : `ends ${iso(cohort.endsAt)}`;
  return `  ${bold(cohort.key)}  ${cohort.name}\n      ${dim(`starts ${iso(cohort.startsAt)}, ${ends}`)}`;
}

/** The database stamps a grant's start with its own now(), so "already over" is judged on that clock. */
async function databaseNow(sql) {
  const [row] = await sql`select now() as now`;
  return row.now;
}

async function requireCohort(sql, options) {
  const key = required(options, 'cohort', 'which cohort this is about, by its key');
  const cohort = await enrolments.cohortByKey(sql, key);
  if (cohort === null) {
    const all = await enrolments.listCohorts(sql);
    const known = all.length === 0 ? '(none exist yet)' : all.map((c) => c.key).join(', ');
    throw new OperatorError(`No cohort with key "${key}". Known keys: ${known}`);
  }
  return cohort;
}

async function commandCohorts(sql) {
  const all = await enrolments.listCohorts(sql);
  if (all.length === 0) {
    note('no cohorts exist yet — create one with `cohort-create`');
    return;
  }
  line(`${bold('Cohorts')} (${all.length})`);
  for (const cohort of all) line(describeCohort(cohort));
}

async function commandCohortCreate(sql, options) {
  const key = required(options, 'key', 'the stable handle operators will type, e.g. spring-2026');
  const name = required(options, 'name', 'what a human calls this class');
  const { startsAt, endsAt } = cohortPeriod(options);
  note(`period ${describeWindow(startsAt, endsAt)}`);
  refuseClosedWindow(startsAt, endsAt, '--ends');
  // Checked here as well as by the unique key, so a dry run does not promise a cohort the real run refuses.
  if ((await enrolments.cohortByKey(sql, key)) !== null) {
    throw new OperatorError(`A cohort with key "${key}" already exists. Choose another --key.`);
  }
  if (endsAt !== null && endsAt <= (await databaseNow(sql))) {
    warn(`this cohort has already ended at ${endsAt.toISOString()} (UTC).`);
  }
  if (options.flags.has('dry-run')) {
    note(`would create cohort "${key}" (${name})`);
    warn('--dry-run: nothing was written');
    return;
  }

  const cohort = await sql.begin((tx) => enrolments.createCohort(tx, { key, name, startsAt, endsAt }));
  ok(`created ${cohort.key} (${cohort.id})`);
  line(describeCohort(cohort));
  if (endsAt === null) {
    warn(
      'this cohort has no end date, so an enrolment in it with no --expires entitles somebody ' +
        'indefinitely. That may be right; it is worth having decided it.',
    );
  }
}

async function commandGrant(sql, options) {
  const cohort = await requireCohort(sql, options);
  const grantedBy = required(options, 'by', 'on whose authority this is granted');
  const reference = required(options, 'reference', 'the external reference this grant rests on');
  const { startsAt, expiresAt } = grantWindow(options);

  const identifiers = await identifiersFor(options);
  const resolution = await resolveIdentifiers(sql, identifiers);
  refuseUnresolved(options, resolution);

  line(
    `${bold('Granting')} ${resolution.resolved.length} enrolment(s) in ${cohort.key} ` +
      `${dim(`by ${grantedBy}, reference ${reference}`)}`,
  );
  const now = await databaseNow(sql);
  const effective = effectiveWindow({ startsAt, expiresAt }, cohort, now);
  note(`each new enrolment entitled ${describeWindow(effective.from, effective.until)}`);
  refuseClosedWindow(
    effective.from,
    effective.until,
    closingBounds(startsAt, expiresAt, cohort, effective.from),
  );
  refuseWindowAlreadyOver(effective.until, now, endedBounds(expiresAt, cohort, effective.until, now));
  if (options.flags.has('dry-run')) {
    for (const { user } of resolution.resolved) note(`would enrol ${user.display_name} (${user.id})`);
    warn('--dry-run: nothing was written');
    return;
  }

  // One transaction for the whole list, so a closed terminal leaves a class wholly enrolled or not.
  const outcomes = await sql.begin(async (tx) => {
    await enrolments.lockLearners(
      tx,
      resolution.resolved.map(({ user }) => user.id),
    );
    const results = [];
    for (const { user } of resolution.resolved) {
      const outcome = await enrolments.grant(tx, {
        cohortId: cohort.id,
        userId: user.id,
        grantedBy,
        reference,
        startsAt,
        expiresAt,
      });
      results.push({ user, outcome });
    }
    return results;
  });

  let granted = 0;
  let already = 0;
  for (const { user, outcome } of outcomes) {
    const who = `${user.display_name} (${user.id})`;
    if (outcome.outcome === 'granted') {
      granted += 1;
      const superseded =
        outcome.supersededId === null ? '' : dim(` (replacing expired ${outcome.supersededId})`);
      ok(`${who}${superseded}`);
    } else {
      already += 1;
      note(`${who} already holds an enrolment in ${cohort.key}; left alone`);
    }
  }
  line();
  note(`${granted} granted, ${already} already enrolled, ${resolution.unknown.length} unknown`);
}

async function commandRevoke(sql, options) {
  const cohort = await requireCohort(sql, options);
  const revokedBy = required(options, 'by', 'on whose authority this is withdrawn');
  const reason = required(options, 'reason', 'why — this is the column worth most six months later');

  const identifiers = await identifiersFor(options);
  const resolution = await resolveIdentifiers(sql, identifiers);
  refuseUnresolved(options, resolution);

  line(`${bold('Revoking')} ${resolution.resolved.length} enrolment(s) in ${cohort.key} ${dim(reason)}`);
  if (options.flags.has('dry-run')) {
    for (const { user } of resolution.resolved) note(`would revoke ${user.display_name} (${user.id})`);
    warn('--dry-run: nothing was written');
    return;
  }

  const outcomes = await sql.begin(async (tx) => {
    await enrolments.lockLearners(
      tx,
      resolution.resolved.map(({ user }) => user.id),
    );
    const results = [];
    for (const { user } of resolution.resolved) {
      const record = await enrolments.revoke(tx, {
        cohortId: cohort.id,
        userId: user.id,
        revokedBy,
        reason,
      });
      results.push({ user, record });
    }
    return results;
  });

  let revoked = 0;
  let nothing = 0;
  for (const { user, record } of outcomes) {
    if (record === null) {
      nothing += 1;
      note(`${user.display_name} (${user.id}) held no live enrolment in ${cohort.key}`);
      continue;
    }
    revoked += 1;
    ok(`${user.display_name} (${user.id}) — ${record.id}`);
  }
  line();
  note(`${revoked} revoked, ${nothing} had nothing to revoke`);
}

async function commandList(sql, options) {
  const cohort = await requireCohort(sql, options);
  const includeRevoked = options.flags.has('all');
  const rows = await enrolments.listForCohort(sql, cohort.id, { includeRevoked });
  line(describeCohort(cohort));
  line();
  if (rows.length === 0) {
    note(includeRevoked ? 'no enrolments at all' : 'nobody is enrolled — add --all to see revoked ones');
    return;
  }
  for (const record of rows) line(describeEnrolment(record));
  line();
  const live = rows.filter((record) => record.entitledNow).length;
  note(`${rows.length} enrolment(s) listed, ${live} entitled right now`);
}

async function commandShow(sql, options) {
  const identifiers = await identifiersFor(options);
  if (identifiers.length !== 1) {
    throw new OperatorError('`show` is about one person. Pass a single --user.');
  }
  const resolution = await resolveIdentifiers(sql, identifiers);
  refuseUnresolved(options, resolution);
  const found = resolution.resolved[0];
  if (found === undefined) {
    note('nothing to show');
    return;
  }
  const { user } = found;
  line(`${bold(user.display_name)} ${dim(`${user.id} · ${user.kind}`)}`);

  const entitlement = await enrolments.entitlementFor(sql, user.id);
  if (entitlement === null) {
    line(`  ${yellow('not entitled right now')}`);
  } else {
    const until = entitlement.until === null ? 'no recorded end' : `until ${iso(entitlement.until)}`;
    line(`  ${green(`entitled via ${entitlement.cohortKey}, ${until}`)}`);
  }

  const history = await enrolments.forUser(sql, user.id);
  line();
  if (history.length === 0) {
    note('no enrolments, ever');
    return;
  }
  for (const record of history) {
    line(`  ${bold(record.cohortKey)}`);
    line(describeEnrolment(record));
  }
  note(`${history.length} enrolment(s) in total, including withdrawn ones`);
}

function usage() {
  line(`${bold('enrolments.mjs')} — Poker Risk Lab cohorts and entitlements`);
  line();
  line('  cohorts                                       list every cohort');
  line('  cohort-create --key K --name N --starts D     create one; --ends D is optional');
  line('  grant  --cohort K --by WHO --reference REF    enrol people; --starts/--expires optional');
  line('  revoke --cohort K --by WHO --reason WHY       withdraw entitlements');
  line('  list   --cohort K [--all]                     who is in a cohort; --all shows revoked');
  line('  show   --user ID                              one person: entitled now, and every record');
  line();
  line('  Dates: 2026-06-26 (UTC), or 2026-06-26T17:00:00+02:00.');
  line('  Offsets run from -12:00 to +14:00, and the minutes of an offset run from 00 to 59.');
  line('  A plain --ends or --expires includes that whole day: access stops at the next UTC midnight.');
  line('  A window that would end before it opens is refused, and nothing is written.');
  line('  A grant whose effective end is already at or before now is refused the same way.');
  line();
  line('  Who to act on, for grant/revoke/show:');
  line('    --user ID          an account id (usr_...) or an OIDC subject. Repeatable');
  line('    --file PATH        one identifier per line; # comments and blank lines ignored');
  line('    --file -           read that list from standard input');
  line('    --skip-unknown     enrol the rest when some identifiers match no account');
  line('    --dry-run          resolve and report, write nothing');
  line();
  line(`${dim('  DATABASE_MIGRATION_URL')}   the migrating identity. Required to WRITE: prl_app holds`);
  line(`${dim('                          ')}   SELECT only on prl.enrolments, on purpose`);
  line(`${dim('  DATABASE_URL')}             fallback; never printed`);
  line();
  line(dim('  There is deliberately no HTTP admin API. The reasoning is at the top of this file.'));
}

const WRITING = new Set(['cohort-create', 'grant', 'revoke']);

async function run(options) {
  const sql = connect(databaseUrl());
  try {
    if (WRITING.has(options.command)) {
      // Named from the server, so the connection string is never parsed or printed.
      const [target] = await sql`select current_database() as database, current_user as role`;
      line(`${bold('Target')} database "${target.database}" as "${target.role}"`);
    }
    if (options.command === 'cohorts') await commandCohorts(sql);
    else if (options.command === 'cohort-create') await commandCohortCreate(sql, options);
    else if (options.command === 'grant') await commandGrant(sql, options);
    else if (options.command === 'revoke') await commandRevoke(sql, options);
    else if (options.command === 'list') await commandList(sql, options);
    else if (options.command === 'show') await commandShow(sql, options);
    // No bare `else` fallthrough, so an unbranched command fails.
    else throw new OperatorError(`Command "${options.command}" has no implementation.`);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.flags.has('help') || options.command === null) {
    usage();
    return;
  }
  if (!COMMANDS.includes(options.command)) {
    throw new OperatorError(`Unknown command "${options.command}". Expected one of: ${COMMANDS.join(', ')}.`);
  }
  await run(options);
}

// Lets the tests import this module without running `main()`.
function startedFromCommandLine() {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (startedFromCommandLine()) {
  try {
    await main();
  } catch (error) {
    line();
    if (error instanceof OperatorError) {
      line(`${red('  ✗')} ${error.message}`);
    } else {
      const help = CONSTRAINT_HELP[error?.constraint_name];
      line(`${red('  ✗')} ${help ?? error?.message ?? String(error)}`);
      if (help !== undefined) {
        // `detail` is not printed. On a check violation it dumps the whole failing row.
        note(dim(`${error.constraint_name}: ${error?.message ?? ''}`));
      } else {
        const detail = [error?.detail, error?.hint, error?.where].filter(Boolean).join(' | ');
        if (detail !== '') note(detail);
      }
      if (process.env.PRL_DEBUG) console.error(redact(error?.stack ?? String(error)));
    }
    line();
    process.exitCode = 1;
  }
}

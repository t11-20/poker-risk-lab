/**
 * The log scrub and the audit redaction share one key rule, so every name the audit log refuses is
 * censored in a log line too, under every spelling. The oracle below is spelled out by hand from
 * `db/migrations/0001` and `0007` and the engine's secret `HandState` fields, not read off the product.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CENSOR, EXPLICIT_SENSITIVE_KEYS, isSensitiveKey, scrubLogObject } from '../src/logging.ts';
import { isForbiddenAuditKey, redactDetail } from '../src/repositories/audit.ts';

const SECRET_NAMES: readonly (readonly string[])[] = [
  // 0001's `audit_log_detail_has_no_forbidden_keys`.
  ['token'],
  ['session', 'token'],
  ['password'],
  ['secret'],
  ['authorization'],
  ['cookie'],
  ['ip'],
  ['ip', 'address'],
  ['user', 'agent'],
  ['invite', 'code'],
  ['deck'],
  ['salt'],
  ['salts'],
  ['hole', 'cards'],
  // 0007's `audit_log_detail_has_no_card_keys`, which also names the engine's secret fields.
  ['hole', 'card'],
  ['cards'],
  ['hole', 'card', 'positions'],
  ['board'],
  ['board', 'positions'],
  ['deck', 'salts'],
  ['deck', 'cursor'],
  ['deck', 'order'],
  ['reveal'],
  // Log-only: user-typed text, and a name with no hint in it.
  ['display', 'name'],
  ['csrf'],
];

const capitalised = (word: string): string => `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

const SPELLINGS: Readonly<Record<string, (words: readonly string[]) => string>> = {
  camelCase: (words) => `${words[0]}${words.slice(1).map(capitalised).join('')}`,
  PascalCase: (words) => words.map(capitalised).join(''),
  snake_case: (words) => words.join('_'),
  'kebab-case': (words) => words.join('-'),
  UPPER_SNAKE: (words) => words.join('_').toUpperCase(),
  UPPERJOINED: (words) => words.join('').toUpperCase(),
  lowerjoined: (words) => words.join(''),
  'dot.case': (words) => words.join('.'),
  'space case': (words) => words.join(' '),
};

/** Depth 6 puts an object's key at scrub depth 5, the last one `MAX_SCRUB_DEPTH` (6) still reads. */
const DEPTHS = [1, 2, 3, 4, 5, 6] as const;
const CONTAINERS = ['object', 'array'] as const;
type Container = (typeof CONTAINERS)[number];

const SECRET = 'SECRET-VALUE-7f3a';

/** The key at `depth` objects down, each nested object reached through `next` or `list[0]`. */
function nested(key: string, depth: number, container: Container): Record<string, unknown> {
  let value: Record<string, unknown> = { [key]: SECRET, kept: 'context' };
  for (let level = 1; level < depth; level += 1) {
    value = container === 'object' ? { next: value } : { list: [value] };
  }
  return value;
}

/** Follows `nested`'s path through an output, stopping at the first non-object. */
function holderIn(output: unknown, depth: number, container: Container): unknown {
  let at = output;
  for (let level = 1; level < depth; level += 1) {
    if (at === null || typeof at !== 'object') return at;
    const step: unknown = Reflect.get(at, container === 'object' ? 'next' : 'list');
    at = container === 'object' ? step : Array.isArray(step) ? step[0] : step;
  }
  return at;
}

/**
 * Where a layer's depth limit cuts before the key is read, mirroring `MAX_SCRUB_DEPTH` (6) and
 * `MAX_DETAIL_DEPTH` (4). Those cases are asserted as truncated, never as passing by the key rule.
 */
const logReachesKey = (depth: number, container: Container): boolean =>
  (container === 'object' ? depth - 1 : 2 * (depth - 1)) < 6;
const auditReachesKey = (depth: number, container: Container): boolean =>
  (container === 'object' ? depth : 2 * depth - 1) <= 4;

interface Case {
  readonly spelling: string;
  readonly key: string;
  readonly depth: number;
  readonly container: Container;
}

const CASES: readonly Case[] = SECRET_NAMES.flatMap((words) =>
  Object.entries(SPELLINGS).flatMap(([spelling, spell]) =>
    DEPTHS.flatMap((depth) =>
      CONTAINERS.map((container) => ({ spelling, key: spell(words), depth, container })),
    ),
  ),
);

const label = (c: Case): string => `${c.key} (${c.spelling}) at depth ${c.depth} in ${c.container}`;

describe('one secret-key rule for log lines and audit details', () => {
  it('enumerates the whole matrix, so a clean result is not an empty sweep', () => {
    assert.equal(SECRET_NAMES.length, 25);
    assert.equal(CASES.length, 25 * 9 * DEPTHS.length * CONTAINERS.length);
  });

  it('the product names are exactly the oracle names, so a new name cannot arrive untested', () => {
    const oracle = SECRET_NAMES.map((words) => words.join('')).sort();
    assert.deepEqual([...EXPLICIT_SENSITIVE_KEYS].sort(), oracle);
  });

  it('PROVED — a log line censors every name, spelling, depth and container', () => {
    const failures: string[] = [];
    let censoredByKey = 0;
    for (const c of CASES) {
      const output = scrubLogObject(nested(c.key, c.depth, c.container));
      if (JSON.stringify(output).includes(SECRET)) {
        failures.push(`${label(c)}: leaked`);
        continue;
      }
      const holder = holderIn(output, c.depth, c.container);
      if (!logReachesKey(c.depth, c.container)) {
        if (holder !== '[truncated]') failures.push(`${label(c)}: expected the depth cap to cut it`);
        continue;
      }
      if (holder === null || typeof holder !== 'object' || Reflect.get(holder, c.key) !== CENSOR) {
        failures.push(`${label(c)}: not censored at its own key`);
        continue;
      }
      if (Reflect.get(holder, 'kept') !== 'context') failures.push(`${label(c)}: lost its neighbour`);
      censoredByKey += 1;
    }
    assert.deepEqual(failures, [], `${failures.length} of ${CASES.length} cases failed`);
    // Objects reach every depth and arrays depths 1-3, which counts depth 1 twice: 9 shapes.
    assert.equal(censoredByKey, 25 * 9 * 9);
  });

  it('PROVED — an audit detail drops every name, spelling, depth and container', () => {
    const failures: string[] = [];
    let droppedByKey = 0;
    for (const c of CASES) {
      const output = redactDetail(nested(c.key, c.depth, c.container));
      if (JSON.stringify(output).includes(SECRET)) {
        failures.push(`${label(c)}: leaked`);
        continue;
      }
      const holder = holderIn(output, c.depth, c.container);
      if (!auditReachesKey(c.depth, c.container)) {
        if (holder !== '[truncated]') failures.push(`${label(c)}: expected the depth cap to cut it`);
        continue;
      }
      if (holder === null || typeof holder !== 'object' || Object.hasOwn(holder, c.key)) {
        failures.push(`${label(c)}: the key survived, which the CHECK's \`?|\` would see`);
        continue;
      }
      const redacted: unknown = Reflect.get(holder, '_redacted');
      if (!Array.isArray(redacted) || !redacted.includes(c.key)) {
        failures.push(`${label(c)}: dropped without being named in _redacted`);
        continue;
      }
      if (Reflect.get(holder, 'kept') !== 'context') failures.push(`${label(c)}: lost its neighbour`);
      droppedByKey += 1;
    }
    assert.deepEqual(failures, [], `${failures.length} of ${CASES.length} cases failed`);
    // Objects reach depths 1-4 and arrays 1-2, which counts depth 1 twice: 6 shapes.
    assert.equal(droppedByKey, 25 * 9 * 6);
  });

  it('the two layers answer every key the same way', () => {
    for (const c of CASES) assert.equal(isForbiddenAuditKey(c.key), isSensitiveKey(c.key), label(c));
  });

  it('the substring pattern also sees a key with its separators removed', () => {
    // Spellings whose lowered form escapes `apikey|api_key|...|hole_?card` until the separator goes.
    for (const key of ['api-key', 'private-key', 'database-url', 'connection-string', 'hole-card-count']) {
      assert.ok(isSensitiveKey(key), key);
      const logged = holderIn(scrubLogObject(nested(key, 2, 'object')), 2, 'object');
      assert.equal(Reflect.get(Object(logged), key), CENSOR, key);
      const audited = holderIn(redactDetail(nested(key, 2, 'object')), 2, 'object');
      assert.deepEqual(Reflect.get(Object(audited), '_redacted'), [key], key);
    }
  });

  it('NEGATIVE CONTROL — keys real call sites log or audit, and near misses, stay readable', () => {
    const readable = [
      // Log call sites in apps/api/src, read on 2026-12-04.
      'handId',
      'roomId',
      'seat',
      'hands',
      'refusal',
      'detail',
      'reason',
      'event',
      'error',
      'players',
      'street',
      'trials',
      'shards',
      'calcMethod',
      'poolEvent',
      'poolDetail',
      'auditEvent',
      'botProfile',
      'ownerId',
      'holderId',
      'fence',
      'userId',
      'wsRefusal',
      'path',
      'graceMs',
      // Audit detail keys written by real call sites.
      'cohortId',
      'cohortKey',
      'enrolmentId',
      'reference',
      'grantedBy',
      'wasLive',
      'route',
      'origin',
      // Exact names must not act as substrings.
      'dashboard',
      'boardSize',
      'revealedAt',
      'cardsDealt',
      'skipped',
      'tip',
      'board-game',
      // Digits are part of a name, so these are not `ip`, `board` or `cards`.
      'ip4',
      'board1',
      'cards2',
    ];
    const censored = readable.filter((key) => isSensitiveKey(key));
    assert.deepEqual(censored, []);
    const output = scrubLogObject(Object.fromEntries(readable.map((key) => [key, 'visible'])));
    for (const key of readable) assert.equal(output[key], 'visible', key);
  });
});

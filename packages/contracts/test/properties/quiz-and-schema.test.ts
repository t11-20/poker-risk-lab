/**
 * The quiz grading rule and the request schemas, checked against oracles that do not come from this
 * package: exact decimal arithmetic for the tolerance, the `rooms` CHECKs read out of the migration
 * for the room body, and the answer shapes for the quiz body. Each checker takes the thing under test
 * as an argument, so the same test also runs it against in-test mutants and expects them caught.
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import {
  contentIdParamsSchema,
  createRoomBodySchema,
  quizAttemptBodySchema,
  scenarioAttemptBodySchema,
  type ToleranceBand,
  withinTolerance,
} from '../../src/index.ts';
import { accepts, schemaErrors } from './schema-check.ts';

type Schema = Readonly<Record<string, unknown>>;
type Grader = (answer: number, band: ToleranceBand) => boolean;
type Json = Record<string, unknown>;

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const intBetween = (next: () => number, low: number, high: number): number =>
  low + Math.floor(next() * (high - low + 1));
const choose = <T>(items: readonly T[], next: () => number): T =>
  items[Math.floor(next() * items.length)] as T;

/** A deep copy that can be edited, for in-test mutants of a schema. */
const editable = (schema: Schema): Json => structuredClone(schema) as Json;

function child(node: Json, ...path: (string | number)[]): Json {
  let at: unknown = node;
  for (const key of path) at = (at as Record<string | number, unknown>)[key];
  assert.ok(typeof at === 'object' && at !== null, `no node at ${path.join('.')}`);
  return at as Json;
}

describe('the schema checker', () => {
  test('refuses what each keyword refuses, so the properties below can rely on it', () => {
    const schema = {
      type: 'object',
      additionalProperties: false,
      required: ['a'],
      properties: {
        a: { type: 'string', minLength: 2, maxLength: 3, pattern: '^[a-z]+$' },
        n: { type: 'integer', minimum: 1, maximum: 2 },
      },
    };
    assert.deepEqual(schemaErrors(schema, { a: 'ab', n: 2 }), []);
    for (const bad of [
      {},
      { a: 'a' },
      { a: 'abcd' },
      { a: 'AB' },
      { a: 'ab', n: 0 },
      { a: 'ab', n: 1.5 },
      { a: 'ab', x: 1 },
      [],
    ]) {
      assert.notDeepEqual(schemaErrors(schema, bad), [], JSON.stringify(bad));
    }
    assert.equal(
      accepts({ type: 'string', maxLength: 1 }, '\u{1F600}'),
      true,
      'a length counts code points, as Ajv does',
    );
    assert.equal(accepts({ type: 'number' }, Number.NaN), false);
    assert.throws(() => schemaErrors({ format: 'email' }, 'x'), /not implemented/);
    assert.throws(() => schemaErrors({ type: ['integer', 'null'] }, null), /not implemented/);
  });
});

const SCALE = 1000n;

/** A decimal with at most three places, kept exact, and the double a client would send for it. */
function decimal(units: bigint): { exact: bigint; double: number } {
  const negative = units < 0n;
  const magnitude = negative ? -units : units;
  const text = `${negative ? '-' : ''}${magnitude / SCALE}.${String(magnitude % SCALE).padStart(3, '0')}`;
  return { exact: units, double: Number(text) };
}

interface ToleranceCase {
  readonly answer: { exact: bigint; double: number };
  readonly value: { exact: bigint; double: number };
  readonly tolerance: { exact: bigint; double: number };
  readonly onEdge: boolean;
}

const TOLERANCE_CASES = 6000;
const TOLERANCE_SEED = 7;

/** Values and tolerances like the shipped quizzes': up to 20,000 with up to three places. */
function toleranceCases(): ToleranceCase[] {
  const next = mulberry32(TOLERANCE_SEED);
  const cases: ToleranceCase[] = [];
  for (let index = 0; index < TOLERANCE_CASES; index += 1) {
    const places = BigInt(10 ** (3 - intBetween(next, 0, 3)));
    const value = (BigInt(intBetween(next, -20_000_000, 20_000_000)) / places) * places;
    const tolerance = BigInt(intBetween(next, 0, 600)) * BigInt(10 ** intBetween(next, 0, 3));
    const sign = next() < 0.5 ? -1n : 1n;
    const roll = index % 4;
    // Edge, a step inside, a step outside, and well outside. A step is 0.001, far above eight ulps.
    const offset =
      roll === 0
        ? tolerance
        : roll === 1
          ? tolerance > 0n
            ? tolerance - 1n
            : 0n
          : roll === 2
            ? tolerance + 1n
            : tolerance * 2n + 50n;
    cases.push({
      answer: decimal(value + sign * offset),
      value: decimal(value),
      tolerance: decimal(tolerance),
      onEdge: roll === 0,
    });
  }
  return cases;
}

function toleranceProblems(grade: Grader, cases: readonly ToleranceCase[]): string[] {
  const problems: string[] = [];
  for (const one of cases) {
    const distance =
      one.answer.exact > one.value.exact
        ? one.answer.exact - one.value.exact
        : one.value.exact - one.answer.exact;
    const truth = distance <= one.tolerance.exact;
    const got = grade(one.answer.double, { value: one.value.double, tolerance: one.tolerance.double });
    if (got !== truth) {
      problems.push(
        `answer ${one.answer.double} for ${one.value.double} ± ${one.tolerance.double}: graded ${got}, exactly ${truth}`,
      );
    }
  }
  for (const answer of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    if (grade(answer, { value: 3, tolerance: 1e9 })) problems.push(`${answer} was accepted`);
  }
  return problems;
}

test('withinTolerance accepts every answer within the stated tolerance, edges included, and refuses one 0.001 beyond', () => {
  const cases = toleranceCases();
  const plainDisagrees = cases.filter(
    (one) => one.onEdge && !(Math.abs(one.answer.double - one.value.double) <= one.tolerance.double),
  ).length;
  assert.ok(
    plainDisagrees >= 100,
    `only ${plainDisagrees} edges where plain <= on doubles refuses; the edge is not reached`,
  );
  assert.deepEqual(toleranceProblems(withinTolerance, cases).slice(0, 5), []);
  for (const [question, value, tolerance, answer] of [
    ['betting-actions-q4', 3, 0.2, 3.2],
    ['pot-odds-q4', 3, 0.2, 2.8],
    ['spr-q2', 3, 0.2, 3.2],
  ] as const) {
    assert.equal(
      withinTolerance(answer, { value, tolerance }),
      true,
      `${question}: ${answer} on the edge of ${value} ± ${tolerance}`,
    );
  }

  const mutants: [string, Grader][] = [
    ['37e48c0fae12: plain <= on doubles', (answer, band) => Math.abs(answer - band.value) <= band.tolerance],
    ['an exclusive edge', (answer, band) => Math.abs(answer - band.value) < band.tolerance],
    ['a slack of 0.001 points', (answer, band) => Math.abs(answer - band.value) <= band.tolerance + 1e-3],
    ['one side only', (answer, band) => answer - band.value <= band.tolerance],
    ['NaN let through', (answer, band) => Number.isNaN(answer) || withinTolerance(answer, band)],
  ];
  for (const [name, grade] of mutants) {
    assert.notDeepEqual(toleranceProblems(grade, cases), [], `${name} was not caught`);
  }
  console.log(
    `      property-tested (${TOLERANCE_CASES} cases, seed ${TOLERANCE_SEED}; ${plainDisagrees} edges where plain <= refuses); ` +
      `${mutants.length} mutants caught`,
  );
});

const MIGRATION = new URL('../../../../db/migrations/0001_initial.sql', import.meta.url);

interface ColumnRule {
  readonly column: string;
  readonly holds: (value: number) => boolean;
  readonly text: string;
}

/** The single-column CHECKs on `prl.rooms`, read out of the migration that creates them. */
function roomChecks(): { name: (value: string) => boolean; columns: Map<string, ColumnRule> } {
  const sql = readFileSync(MIGRATION, 'utf8');
  const table = /CREATE TABLE prl\.rooms \(([\s\S]*?)\n\);/.exec(sql)?.[1];
  assert.ok(table !== undefined, 'no CREATE TABLE prl.rooms in 0001_initial.sql');
  const nameShape = /char_length\(name\) BETWEEN (\d+) AND (\d+) AND name = btrim\(name\)/.exec(table);
  assert.ok(nameShape !== null, 'rooms_name_shape is not where it was');
  const [low, high] = [Number(nameShape[1]), Number(nameShape[2])];
  const columns = new Map<string, ColumnRule>();
  for (const match of table.matchAll(/CHECK \(\s*(\w+) BETWEEN (\d+) AND (\d+)\s*\)/g)) {
    const [from, to] = [Number(match[2]), Number(match[3])];
    columns.set(match[1] ?? '', {
      column: match[1] ?? '',
      holds: (v) => v >= from && v <= to,
      text: match[0],
    });
  }
  for (const match of table.matchAll(/CHECK \(\s*(\w+) (>=|>) (\d+)\s*\)/g)) {
    const bound = Number(match[3]);
    const strict = match[2] === '>';
    columns.set(match[1] ?? '', {
      column: match[1] ?? '',
      holds: (v) => (strict ? v > bound : v >= bound),
      text: match[0],
    });
  }
  // Postgres char_length counts characters and btrim with no argument trims spaces only.
  const name = (value: string): boolean => {
    const length = [...value].length;
    return length >= low && length <= high && value.replace(/^ +| +$/g, '') === value;
  };
  return { name, columns };
}

const FIELD_COLUMNS: Readonly<Record<string, string>> = {
  maxSeats: 'max_seats',
  smallBlind: 'small_blind',
  bigBlind: 'big_blind',
  ante: 'ante',
  startingStack: 'starting_stack',
  actionTimeoutSeconds: 'action_timeout_seconds',
};

const VALID_ROOM = {
  name: 'Bot table',
  maxSeats: 6,
  smallBlind: 1,
  bigBlind: 2,
  startingStack: 200,
} as const;

const NAME_CASES = 4000;
const NAME_SEED = 11;
const EDGE = [...'abcXYZ019'];
const NAME_LIKE = [...'abcXYZ019', ' ', "'", '.', '_', '-'];
const NAME_ALPHABET = [...'abcXYZ019', ' ', ' ', "'", '.', '_', '-', '\t', ' ', 'é', '\u{1F600}', '\u200B'];

function roomNames(): string[] {
  const out: string[] = [];
  for (let length = 0; length <= 60; length += 1) {
    out.push(
      'a'.repeat(length),
      `A${' b'.repeat(Math.max(0, (length - 2) >> 1))}${length % 2 === 0 ? '' : 'c'}Z`.slice(0, length),
    );
  }
  // Half from every character, half shaped like a real name, so lengths near both bounds are accepted.
  const next = mulberry32(NAME_SEED);
  for (let index = 0; index < NAME_CASES; index += 1) {
    const length = intBetween(next, 0, 52);
    const alphabet = index % 2 === 0 ? NAME_ALPHABET : NAME_LIKE;
    const edge = alphabet === NAME_LIKE ? EDGE : alphabet;
    out.push(
      Array.from({ length }, (_, i) => choose(i === 0 || i === length - 1 ? edge : alphabet, next)).join(''),
    );
  }
  return out;
}

/** Every body the contract lets through must also satisfy the table it is written to. */
function roomProblems(schema: Schema): { problems: string[]; accepted: number; refusedByTable: number } {
  const checks = roomChecks();
  const problems: string[] = [];
  let accepted = 0;
  let refusedByTable = 0;
  for (const name of roomNames()) {
    if (!checks.name(name)) refusedByTable += 1;
    if (!accepts(schema, { ...VALID_ROOM, name })) continue;
    accepted += 1;
    if (!checks.name(name))
      problems.push(`name ${JSON.stringify(name)} passes the contract and fails rooms_name_shape`);
  }
  for (const [field, column] of Object.entries(FIELD_COLUMNS)) {
    const rule = checks.columns.get(column);
    if (rule === undefined) {
      problems.push(`no single-column CHECK found for ${column}`);
      continue;
    }
    for (let value = -5; value <= 400; value += 1) {
      if (accepts(schema, { ...VALID_ROOM, [field]: value }) && !rule.holds(value)) {
        problems.push(`${field} ${value} passes the contract and fails ${rule.text}`);
      }
    }
  }
  return { problems, accepted, refusedByTable };
}

test('every room the contract accepts satisfies the rooms table it is written to', () => {
  const { problems, accepted, refusedByTable } = roomProblems(createRoomBodySchema);
  assert.ok(
    accepted >= 1000 && refusedByTable >= 600,
    `${accepted} names accepted, ${refusedByTable} the table refuses`,
  );
  assert.deepEqual(problems, []);

  const mutants: [string, (schema: Json) => void][] = [
    [
      '3d23da1f03a2: one character allowed',
      (s) => {
        const name = child(s, 'properties', 'name');
        name['minLength'] = 1;
        name['pattern'] = "^[A-Za-z0-9][A-Za-z0-9 '._-]{0,38}[A-Za-z0-9]$|^[A-Za-z0-9]$";
      },
    ],
    [
      'a name longer than the column allows',
      (s) => {
        const name = child(s, 'properties', 'name');
        name['maxLength'] = 60;
        name['pattern'] = "^[A-Za-z0-9][A-Za-z0-9 '._-]{0,58}[A-Za-z0-9]$";
      },
    ],
    [
      'a trailing space allowed',
      (s) => (child(s, 'properties', 'name')['pattern'] = "^[A-Za-z0-9][A-Za-z0-9 '._-]{0,39}$"),
    ],
    ['seven seats', (s) => (child(s, 'properties', 'maxSeats')['maximum'] = 7)],
    ['a free small blind', (s) => (child(s, 'properties', 'smallBlind')['minimum'] = 0)],
    ['a 301-second clock', (s) => (child(s, 'properties', 'actionTimeoutSeconds')['maximum'] = 301)],
  ];
  for (const [name, mutate] of mutants) {
    const copy = editable(createRoomBodySchema);
    mutate(copy);
    assert.notDeepEqual(roomProblems(copy).problems, [], `${name} was not caught`);
  }
  console.log(
    '      proved (exhaustive over each bounded field on -5..400); names: examples at every length 0..60 and ' +
      `property-tested (${NAME_CASES} names, seed ${NAME_SEED}); ${mutants.length} mutants caught. ` +
      'Cross-field rules (big blind above small, ante within it, stack of two big blinds) are not the schema’s.',
  );
});

/** The answer a learner sends for each question kind, and the one field each kind needs. */
const ANSWER_FIELDS = { choice: 'index', number: 'value', action: 'action' } as const;
const ACTIONS = ['fold', 'check', 'call', 'bet', 'raise'] as const;

function contentId(next: () => number): string {
  const head = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const tail = `${head}-`;
  const length = intBetween(next, 1, 80);
  return Array.from({ length }, (_, i) => choose([...(i === 0 ? head : tail)], next)).join('');
}

function validAnswer(kind: keyof typeof ANSWER_FIELDS, next: () => number): Json {
  if (kind === 'choice') return { kind, index: intBetween(next, 0, 5) };
  if (kind === 'number') return { kind, value: (next() - 0.5) * 2e5 };
  return { kind, action: choose(ACTIONS, next) };
}

interface AttemptMutation {
  readonly name: string;
  readonly apply: (body: Json, answer: Json, next: () => number) => void;
}

/** Each is refused by the rule that an answer carries exactly the one field its kind needs. */
const ATTEMPT_MUTATIONS: readonly AttemptMutation[] = [
  {
    name: 'the kind’s own field missing',
    apply: (_b, a) => Reflect.deleteProperty(a, ANSWER_FIELDS[a['kind'] as keyof typeof ANSWER_FIELDS]),
  },
  {
    name: 'another kind’s field instead of its own',
    apply: (_b, a, next) => {
      const kind = a['kind'] as keyof typeof ANSWER_FIELDS;
      Reflect.deleteProperty(a, ANSWER_FIELDS[kind]);
      const other = choose(
        (Object.keys(ANSWER_FIELDS) as (keyof typeof ANSWER_FIELDS)[]).filter((k) => k !== kind),
        next,
      );
      Object.assign(a, { ...validAnswer(other, next), kind });
    },
  },
  { name: 'an extra field in the answer', apply: (_b, a) => (a['note'] = 'x') },
  {
    name: 'a kind that is none of the three',
    apply: (_b, a, next) => (a['kind'] = choose(['Choice', 'numeric', 'decision', '', 3], next)),
  },
  {
    name: 'a field of the wrong type',
    apply: (_b, a, next) => {
      const kind = a['kind'] as keyof typeof ANSWER_FIELDS;
      a[ANSWER_FIELDS[kind]] =
        kind === 'action' ? choose(['allin', 'Fold', '', 1], next) : choose(['1', null, true, 0.5, -1], next);
      if (kind === 'number' && typeof a['value'] === 'number') a['value'] = '3.2';
    },
  },
  {
    name: 'a question id that is not a content id',
    apply: (b, _a, next) => (b['questionId'] = choose(['Bad-Id', '-x', '', 'a b', 'x'.repeat(81)], next)),
  },
  { name: 'no question id', apply: (b) => Reflect.deleteProperty(b, 'questionId') },
  { name: 'an extra field in the body', apply: (b) => (b['userId'] = 'user_1') },
];

const ATTEMPT_CASES = 3200;
const ATTEMPT_SEED = 5;

function attemptProblems(schema: Schema): { problems: string[]; reached: Map<string, number> } {
  const next = mulberry32(ATTEMPT_SEED);
  const problems: string[] = [];
  const reached = new Map<string, number>();
  for (let index = 0; index < ATTEMPT_CASES; index += 1) {
    const kind = choose(Object.keys(ANSWER_FIELDS) as (keyof typeof ANSWER_FIELDS)[], next);
    const answer = validAnswer(kind, next);
    const body: Json = { questionId: contentId(next), answer };
    if (!accepts(schema, body))
      problems.push(`case ${index}: a well-formed ${kind} answer was refused: ${JSON.stringify(body)}`);
    const mutation = ATTEMPT_MUTATIONS[index % ATTEMPT_MUTATIONS.length] as AttemptMutation;
    const broken = structuredClone(body);
    mutation.apply(broken, broken['answer'] as Json, next);
    reached.set(mutation.name, (reached.get(mutation.name) ?? 0) + 1);
    if (accepts(schema, broken))
      problems.push(`case ${index}: ${mutation.name} was accepted: ${JSON.stringify(broken)}`);
  }
  return { problems, reached };
}

/**
 * What the schema admits read strictly. The API coerces first ("1" and true become 1, null becomes 0),
 * so what it refuses before grading is checked through its own Ajv in `apps/api/test/properties/`.
 */
test('read strictly, the quiz attempt schema admits exactly the field each kind needs', () => {
  const { problems, reached } = attemptProblems(quizAttemptBodySchema);
  for (const mutation of ATTEMPT_MUTATIONS) {
    assert.ok(
      (reached.get(mutation.name) ?? 0) >= 300,
      `${mutation.name}: ${reached.get(mutation.name)} cases`,
    );
  }
  assert.deepEqual(problems.slice(0, 5), []);

  const mutants: [string, (schema: Json) => void][] = [
    [
      'f14491766013: one flat answer object, every field optional',
      (s) => {
        const answer = child(s, 'properties', 'answer');
        Reflect.deleteProperty(answer, 'oneOf');
        Reflect.deleteProperty(answer, 'discriminator');
        answer['additionalProperties'] = false;
        answer['properties'] = {
          kind: { type: 'string', enum: ['choice', 'number', 'action'] },
          index: { type: 'integer', minimum: 0, maximum: 9 },
          value: { type: 'number', minimum: -1e9, maximum: 1e9 },
          action: { type: 'string', enum: [...ACTIONS] },
        };
      },
    ],
    [
      'the number branch not requiring its value',
      (s) => (child(s, 'properties', 'answer', 'oneOf', 1)['required'] = ['kind']),
    ],
    [
      'extra fields allowed in a choice',
      (s) => (child(s, 'properties', 'answer', 'oneOf', 0)['additionalProperties'] = true),
    ],
    ['any question id', (s) => (child(s, 'properties', 'questionId')['pattern'] = '^.*$')],
  ];
  for (const [name, mutate] of mutants) {
    const copy = editable(quizAttemptBodySchema);
    mutate(copy);
    assert.notDeepEqual(attemptProblems(copy).problems, [], `${name} was not caught`);
  }
  console.log(
    `      property-tested (${ATTEMPT_CASES} cases, seed ${ATTEMPT_SEED}, ${ATTEMPT_MUTATIONS.length} refusal rules, each >= 300); ` +
      `${mutants.length} mutants caught`,
  );
});

const CONTENT_DATA = new URL('../../../content/data/', import.meta.url);

function readArrays(relative: string): Json[] {
  const url = new URL(relative, CONTENT_DATA);
  const files = relative.endsWith('/')
    ? readdirSync(url)
        .filter((name) => name.endsWith('.json'))
        .map((name) => new URL(name, url))
    : [url];
  return files.flatMap((file) => JSON.parse(readFileSync(file, 'utf8')) as Json[]);
}

/**
 * Everything a learner's browser sends about bundled content: ids in paths, quiz answers, scenario attempts.
 * Numeric answers are sent as 0 here; their real values go through the API's own validator in `apps/api`.
 */
function bundledRequestProblems(schemas: { ids: Schema; attempt: Schema; scenario: Schema }): {
  problems: string[];
  requests: number;
} {
  const problems: string[] = [];
  let requests = 0;
  const send = (schema: Schema, body: unknown, what: string): void => {
    requests += 1;
    const errors = schemaErrors(schema, body);
    if (errors.length > 0) problems.push(`${what}: ${errors.join('; ')}`);
  };
  const lessons = readArrays('lessons/');
  const scenarios = readArrays('scenarios/');
  const quizzes = readArrays('quizzes.json');
  const glossary = readArrays('glossary.json');
  assert.ok(
    lessons.length > 0 && scenarios.length > 0 && quizzes.length > 0 && glossary.length > 0,
    'content data not found',
  );
  for (const record of [...lessons, ...scenarios, ...quizzes, ...glossary]) {
    send(schemas.ids, { id: record['id'] }, `id ${String(record['id'])}`);
  }
  for (const quiz of quizzes) {
    for (const question of quiz['questions'] as Json[]) {
      const questionId = question['id'];
      if (question['kind'] === 'multipleChoice') {
        (question['options'] as unknown[]).forEach((_, index) => {
          send(
            schemas.attempt,
            { questionId, answer: { kind: 'choice', index } },
            `${String(questionId)} option ${index}`,
          );
        });
      } else if (question['kind'] === 'numeric') {
        send(
          schemas.attempt,
          { questionId, answer: { kind: 'number', value: 0 } },
          `${String(questionId)} number`,
        );
      } else {
        for (const action of ACTIONS)
          send(
            schemas.attempt,
            { questionId, answer: { kind: 'action', action } },
            `${String(questionId)} ${action}`,
          );
      }
    }
  }
  for (const scenario of scenarios) {
    const seats = scenario['seats'] as Json[];
    const hero = seats.find((seat) => seat['isHero'] === true);
    const committed = (scenario['committedThisStreet'] ?? {}) as Record<string, number>;
    const allIn = Number(hero?.['stack'] ?? 0) + (committed[String(hero?.['seat'])] ?? 0);
    for (const action of ACTIONS) {
      const body = action === 'bet' || action === 'raise' ? { action, to: allIn } : { action };
      send(schemas.scenario, body, `${String(scenario['id'])} ${action}`);
    }
  }
  return { problems, requests };
}

test('every request a learner can make about the bundled content passes its schema', () => {
  const live: { ids: Schema; attempt: Schema; scenario: Schema } = {
    ids: contentIdParamsSchema,
    attempt: quizAttemptBodySchema,
    scenario: scenarioAttemptBodySchema,
  };
  const { problems, requests } = bundledRequestProblems(live);
  assert.ok(requests >= 500, `${requests} requests built from the bundle`);
  assert.deepEqual(problems, []);

  const mutants: [string, () => typeof live][] = [
    [
      'ids capped at 20 characters',
      () => ({
        ...live,
        ids: {
          ...contentIdParamsSchema,
          properties: { id: { type: 'string', pattern: '^[a-z0-9-]{1,20}$' } },
        },
      }),
    ],
    [
      'choice indices capped below the longest question',
      () => {
        const copy = editable(quizAttemptBodySchema);
        child(copy, 'properties', 'answer', 'oneOf', 0, 'properties', 'index')['maximum'] = 2;
        return { ...live, attempt: copy };
      },
    ],
    [
      'a raise-to capped below a bundled stack',
      () => {
        const copy = editable(scenarioAttemptBodySchema);
        child(copy, 'properties', 'to')['maximum'] = 400;
        return { ...live, scenario: copy };
      },
    ],
  ];
  for (const [name, build] of mutants) {
    assert.notDeepEqual(bundledRequestProblems(build()).problems, [], `${name} was not caught`);
  }
  console.log(
    '      proved (exhaustive over bundled ids, options and actions, read strictly; numeric answers sent as 0 only, ' +
      `their real values are checked in apps/api): ${requests} requests; ${mutants.length} mutants caught`,
  );
});

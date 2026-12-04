/**
 * Quiz attempt bodies through the validator production uses: the app's own Ajv, built with the options in
 * `app.ts`, compiling the `$ref` the route registers. With `coerceTypes: 'array'` a body is coerced before
 * it is checked, so the contract is "refused, or graded as the value it coerces to", recorded as observed.
 */

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { content } from '@prl/content';
import { quizAttemptBodySchema } from '@prl/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { buildApp, registerRoutes } from '../../src/app.ts';
import { loadConfig } from '../../src/config.ts';
import contentRoutes from '../../src/routes/content.ts';

type Json = Record<string, unknown>;
type Validate = ((body: unknown) => boolean) & { errors?: unknown };

let app: FastifyInstance;
let compile: (schema: Json) => Validate;
let production: Validate;
let csrf: { token: string; cookie: string };
let mutantIds = 0;

before(async () => {
  app = await buildApp({
    config: loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://unused:unused@127.0.0.1:1/unused',
      PUBLIC_WEB_ORIGIN: 'http://localhost:3000',
      SESSION_COOKIE_SECRET: 'Zk7pQ2vR9tX4bN6mL1sD8gH3jF5wC0yA',
      RATE_LIMIT_MAX: '5000',
    }),
    database: { ping: async () => ({ ok: true }), close: async () => undefined },
  });
  let captured: FastifyRequest | null = null;
  app.get('/api/v1/test-validator', (request, reply) => {
    captured = request;
    void reply.send({ token: reply.generateCsrf() });
  });
  await registerRoutes(app, [contentRoutes]);
  const response = await app.inject({ method: 'GET', url: '/api/v1/test-validator' });
  const request = captured as FastifyRequest | null;
  assert.ok(request !== null, 'the capture route did not run');
  compile = (schema) => request.compileValidationSchema(schema, 'body') as Validate;
  production = compile({ $ref: 'prl:quizAttemptBody#' });
  const secret = response.cookies.find((cookie) => cookie.name === 'prl_csrf');
  assert.ok(secret !== undefined, 'no csrf cookie');
  csrf = { token: String((response.json() as Json)['token']), cookie: `prl_csrf=${secret.value}` };
});

after(async () => {
  await app.close();
});

/** A mutant needs its own `$id`: the app's Ajv refuses a second schema under one it already holds. */
function compileMutant(schema: Json): Validate {
  mutantIds += 1;
  return compile({ ...schema, $id: `prl:quizAttemptBodyMutant${mutantIds}` });
}

async function attempt(quizId: string, body: unknown): Promise<{ status: number; body: Json }> {
  const response = await app.inject({
    method: 'POST',
    url: `/api/v1/content/quizzes/${quizId}/attempt`,
    payload: body as Json,
    headers: { 'x-csrf-token': csrf.token, cookie: csrf.cookie },
  });
  return { status: response.statusCode, body: response.json() as Json };
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const choose = <T>(items: readonly T[], next: () => number): T =>
  items[Math.floor(next() * items.length)] as T;

const ACTIONS = ['fold', 'check', 'call', 'bet', 'raise'] as const;
const FIELD = { choice: 'index', number: 'value', action: 'action' } as const;
type Kind = keyof typeof FIELD;

/** Bodies the validator takes as they are. Values span the whole declared range, not just 0. */
function wellFormed(kind: Kind, next: () => number): Json {
  const value =
    kind === 'choice'
      ? Math.floor(next() * 10)
      : kind === 'number'
        ? choose([0, -1e9, 1e9, 33.33, -0.5, 2.5, (next() - 0.5) * 2e9], next)
        : choose(ACTIONS, next);
  return { kind, [FIELD[kind]]: value };
}

/** Coerced to the right-hand value before grading: observed against the app on 2026-12-04. */
const COERCED: readonly [Kind, unknown, unknown][] = [
  ['choice', '1', 1],
  ['choice', ' 1', 1],
  ['choice', '01', 1],
  ['choice', true, 1],
  ['choice', false, 0],
  ['choice', null, 0],
  ['choice', [2], 2],
  ['number', '3.2', 3.2],
  ['number', ' 2', 2],
  ['number', '1e3', 1000],
  ['number', '0x10', 16],
  ['number', '+3', 3],
  ['number', true, 1],
  ['number', false, 0],
  ['number', null, 0],
  ['number', [3.2], 3.2],
  ['action', ['fold'], 'fold'],
];

/** Spellings that coerce to a non-finite number, which only the field's bounds refuse. */
const NON_FINITE = ['Infinity', '-Infinity', ' Infinity', ['Infinity'], '1e400', '-1e400'] as const;

/** Refused before grading. */
const REFUSED: readonly [Kind, unknown][] = [
  ...NON_FINITE.map((sent): [Kind, unknown] => ['number', sent]),
  ...NON_FINITE.map((sent): [Kind, unknown] => ['choice', sent]),
  ['choice', 0.5],
  ['choice', -1],
  ['choice', 10],
  ['choice', 'x'],
  ['choice', ''],
  ['choice', [1, 2]],
  ['choice', {}],
  ['choice', '10'],
  ['choice', '-1'],
  ['choice', '0.5'],
  ['choice', [10]],
  ['choice', [-1]],
  ['number', 'x'],
  ['number', ''],
  ['number', 'NaN'],
  ['number', '1_0'],
  ['number', 1e10],
  ['number', -1e10],
  ['number', {}],
  ['number', '10000000000'],
  ['number', '-1e10'],
  ['number', [1e10]],
  ['action', 1],
  ['action', true],
  ['action', null],
  ['action', 'Fold'],
  ['action', 'allin'],
  ['action', ''],
];

/** Multiple-choice questions by their correct index, so a coerced index can be graded as the right answer. */
function choiceAnswering(index: number): { quizId: string; questionId: string } {
  for (const quiz of content().quizzes) {
    for (const question of quiz.questions) {
      if (question.kind === 'multipleChoice' && question.correctIndex === index)
        return { quizId: quiz.id, questionId: question.id };
    }
  }
  throw new Error(`no question whose answer is option ${index}`);
}

function firstOf(kind: 'numeric' | 'decision'): { quizId: string; questionId: string } {
  for (const quiz of content().quizzes) {
    const question = quiz.questions.find((one) => one.kind === kind);
    if (question !== undefined) return { quizId: quiz.id, questionId: question.id };
  }
  throw new Error(`no ${kind} question in the bundle`);
}

/**
 * A wrong answer's response is the same whatever was sent, so each coerced form is aimed at the right
 * answer and must come back correct. Numbers coerced from true, false and null are checked at the
 * validator only: no bundled question's answer is 0 or 1.
 */
test('the API grades a coercible answer as the value it coerces to, and refuses the rest before grading', async () => {
  let routed = 0;
  const graded = async (quizId: string, questionId: string, answer: Json): Promise<Json> => {
    const response = await attempt(quizId, { questionId, answer });
    assert.equal(response.status, 200, `${JSON.stringify(answer)}: ${JSON.stringify(response.body)}`);
    routed += 1;
    return response.body;
  };
  for (const [kind, sent, as] of COERCED) {
    const body = { questionId: 'any-question', answer: { kind, [FIELD[kind]]: structuredClone(sent) } };
    assert.ok(production(body), `${JSON.stringify(sent)} as a ${kind} was refused`);
    assert.deepEqual(body.answer, { kind, [FIELD[kind]]: as }, `${JSON.stringify(sent)} as a ${kind}`);
    if (kind !== 'choice') continue;
    const { quizId, questionId } = choiceAnswering(as as number);
    const right = await graded(quizId, questionId, { kind, index: sent });
    assert.equal(right['correct'], true, `${JSON.stringify(sent)} is not graded as option ${String(as)}`);
    assert.deepEqual(right, await graded(quizId, questionId, { kind, index: as }));
  }
  const numeric = firstOf('numeric');
  const probe = await graded(numeric.quizId, numeric.questionId, { kind: 'number', value: 0 });
  const value = Number((probe['expected'] as Json)['value']);
  for (const sent of [String(value), ` ${value}`, `+${value}`, [value], [String(value)]]) {
    const right = await graded(numeric.quizId, numeric.questionId, { kind: 'number', value: sent });
    assert.equal(right['correct'], true, `${JSON.stringify(sent)} is not graded as ${value}`);
  }
  const decision = firstOf('decision');
  const byAction = new Map<string, string>();
  for (const action of ACTIONS) {
    const plain = await graded(decision.quizId, decision.questionId, { kind: 'action', action });
    byAction.set(action, JSON.stringify(plain));
    const wrapped = await graded(decision.quizId, decision.questionId, { kind: 'action', action: [action] });
    assert.deepEqual(wrapped, plain, `[${action}] is not graded as ${action}`);
  }
  assert.ok(
    new Set(byAction.values()).size >= 2,
    'every action is graded alike, so the comparison shows nothing',
  );
  for (const [kind, sent] of REFUSED) {
    const { quizId, questionId } =
      kind === 'choice' ? choiceAnswering(1) : firstOf(kind === 'number' ? 'numeric' : 'decision');
    const body = { questionId, answer: { kind, [FIELD[kind]]: sent } };
    assert.equal(
      production(structuredClone(body)),
      false,
      `${JSON.stringify(sent)} as a ${kind} was accepted`,
    );
    const refused = await attempt(quizId, body);
    assert.equal(
      refused.status,
      400,
      `${JSON.stringify(sent)} reached grading: ${JSON.stringify(refused.body)}`,
    );
    routed += 1;
  }
  for (const kind of [['choice'], 1, null, 'Choice']) {
    const { quizId, questionId } = choiceAnswering(1);
    const body = { questionId, answer: { kind, index: 1 } };
    assert.equal(production(structuredClone(body)), false, `kind ${JSON.stringify(kind)} was accepted`);
    assert.equal((await attempt(quizId, body)).status, 400);
    routed += 1;
  }
  console.log(
    `      examples (${COERCED.length} coerced and ${REFUSED.length + 4} refused inputs, ` +
      `${routed} requests through the route)`,
  );
});

type Mutation = {
  name: string;
  coerces?: true;
  apply: (body: Json, answer: Json, next: () => number) => void;
};

const MUTATIONS: readonly Mutation[] = [
  { name: 'no kind', apply: (_b, a) => Reflect.deleteProperty(a, 'kind') },
  { name: 'no field for its kind', apply: (_b, a) => Reflect.deleteProperty(a, FIELD[a['kind'] as Kind]) },
  {
    name: 'another kind’s field instead of its own',
    apply: (_b, a, next) => {
      const kind = a['kind'] as Kind;
      Reflect.deleteProperty(a, FIELD[kind]);
      const other = choose(
        (Object.keys(FIELD) as Kind[]).filter((one) => one !== kind),
        next,
      );
      Object.assign(a, { ...wellFormed(other, next), kind });
    },
  },
  { name: 'an extra field in the answer', apply: (_b, a) => (a['note'] = 'x') },
  {
    name: 'a kind that is none of the three',
    apply: (_b, a, next) => (a['kind'] = choose(['Choice', '', 3], next)),
  },
  {
    name: 'a field of a type that does not coerce',
    apply: (_b, a, next) => {
      const kind = a['kind'] as Kind;
      a[FIELD[kind]] = choose(
        REFUSED.filter(([one]) => one === kind).map(([, value]) => value),
        next,
      );
    },
  },
  {
    name: 'a field of a type that coerces',
    coerces: true,
    apply: (_b, a, next) => {
      const kind = choose(['choice', 'number'] as const, next);
      const [, sent] = choose(
        COERCED.filter(([one]) => one === kind),
        next,
      );
      a['kind'] = kind;
      for (const field of Object.values(FIELD)) Reflect.deleteProperty(a, field);
      a[FIELD[kind]] = structuredClone(sent);
    },
  },
  {
    name: 'a question id that is not a content id',
    apply: (b, _a, next) =>
      (b['questionId'] = choose(['Bad-Id', '-x', '', 'a b', 'x'.repeat(81), null], next)),
  },
  { name: 'no question id', apply: (b) => Reflect.deleteProperty(b, 'questionId') },
  { name: 'an extra field in the body', apply: (b) => (b['userId'] = 'user_1') },
];

const CASES = 3000;
const SEED = 11;

function generatedProblems(validate: Validate): { problems: string[]; reached: Map<string, number> } {
  const next = mulberry32(SEED);
  const problems: string[] = [];
  const reached = new Map<string, number>();
  for (let index = 0; index < CASES; index += 1) {
    const kind = choose(Object.keys(FIELD) as Kind[], next);
    const body: Json = { questionId: `q-${Math.floor(next() * 1000)}`, answer: wellFormed(kind, next) };
    const taken = structuredClone(body);
    if (!validate(taken)) problems.push(`case ${index}: well-formed and refused: ${JSON.stringify(body)}`);
    else if (JSON.stringify(taken) !== JSON.stringify(body))
      problems.push(`case ${index}: a well-formed body changed: ${JSON.stringify(taken)}`);
    const mutation = MUTATIONS[index % MUTATIONS.length] as Mutation;
    const broken = structuredClone(body);
    mutation.apply(broken, broken['answer'] as Json, next);
    reached.set(mutation.name, (reached.get(mutation.name) ?? 0) + 1);
    const accepted = validate(structuredClone(broken));
    if (accepted !== (mutation.coerces === true))
      problems.push(
        `case ${index}: ${mutation.name} was ${accepted ? 'accepted' : 'refused'}: ${JSON.stringify(broken)}`,
      );
  }
  return { problems, reached };
}

const editable = (): Json => structuredClone(quizAttemptBodySchema) as unknown as Json;

function child(node: Json, ...path: (string | number)[]): Json {
  let at: unknown = node;
  for (const key of path) at = (at as Record<string | number, unknown>)[key];
  assert.ok(typeof at === 'object' && at !== null, `no node at ${path.join('.')}`);
  return at as Json;
}

test('generated quiz attempts: the API takes a well-formed body as it is and refuses each broken one', () => {
  const { problems, reached } = generatedProblems(production);
  assert.deepEqual(problems.slice(0, 5), []);
  for (const mutation of MUTATIONS) {
    assert.ok(
      (reached.get(mutation.name) ?? 0) >= 250,
      `${mutation.name}: ${reached.get(mutation.name)} cases`,
    );
  }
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
    [
      'M6: a value bounded to 0..1',
      (s) => (child(s, 'properties', 'answer', 'oneOf', 1, 'properties', 'value')['maximum'] = 1),
    ],
  ];
  for (const [name, mutate] of mutants) {
    const copy = editable();
    mutate(copy);
    assert.notDeepEqual(generatedProblems(compileMutant(copy)).problems, [], `${name} was not caught`);
  }
  console.log(
    `      property-tested (${CASES} cases, seed ${SEED}, ${MUTATIONS.length} mutations, each >= 250); ` +
      `${mutants.length} schema mutants caught`,
  );
});

/** Every answer the bundle allows: each option, each action, each numeric answer at and around its value. */
async function bundledBodies(): Promise<{ quizId: string; body: Json }[]> {
  const bodies: { quizId: string; body: Json }[] = [];
  for (const quiz of content().quizzes) {
    for (const question of quiz.questions) {
      const questionId = question.id;
      if (question.kind === 'multipleChoice') {
        question.options.forEach((_, index) => {
          bodies.push({ quizId: quiz.id, body: { questionId, answer: { kind: 'choice', index } } });
        });
      } else if (question.kind === 'numeric') {
        const probe = await attempt(quiz.id, { questionId, answer: { kind: 'number', value: 0 } });
        const value = Number((probe.body['expected'] as Json | undefined)?.['value']);
        assert.ok(
          Number.isFinite(value),
          `${questionId} has no expected value: ${JSON.stringify(probe.body)}`,
        );
        for (const answer of [value, value + question.tolerance, value - question.tolerance]) {
          bodies.push({ quizId: quiz.id, body: { questionId, answer: { kind: 'number', value: answer } } });
        }
      } else {
        for (const action of ACTIONS)
          bodies.push({ quizId: quiz.id, body: { questionId, answer: { kind: 'action', action } } });
      }
    }
  }
  return bodies;
}

test('every answer a learner can give to a bundled question passes the API’s validator unchanged', async () => {
  const bodies = await bundledBodies();
  const values = bodies.flatMap(({ body }) => {
    const value = (body['answer'] as Json)['value'];
    return typeof value === 'number' && value !== 0 ? [value] : [];
  });
  assert.ok(bodies.length >= 301, `${bodies.length} bodies built from the bundle`);
  assert.ok(values.filter((value) => value > 1).length >= 50, `${values.length} non-zero numeric answers`);
  const problemsWith = (validate: Validate): string[] =>
    bodies.flatMap(({ body }) => {
      const taken = structuredClone(body);
      return validate(taken) && JSON.stringify(taken) === JSON.stringify(body) ? [] : [JSON.stringify(body)];
    });
  assert.deepEqual(problemsWith(production), []);
  for (const { quizId, body } of bodies) {
    const graded = await attempt(quizId, body);
    assert.equal(graded.status, 200, `${JSON.stringify(body)}: ${JSON.stringify(graded.body)}`);
  }
  const mutants: [string, (schema: Json) => void][] = [
    [
      'M6: a value bounded to 0..1',
      (s) => (child(s, 'properties', 'answer', 'oneOf', 1, 'properties', 'value')['maximum'] = 1),
    ],
    [
      'a value bounded below 0',
      (s) => (child(s, 'properties', 'answer', 'oneOf', 1, 'properties', 'value')['minimum'] = 0),
    ],
    [
      'choice indices capped below the longest question',
      (s) => (child(s, 'properties', 'answer', 'oneOf', 0, 'properties', 'index')['maximum'] = 2),
    ],
    [
      'an action left out',
      (s) =>
        (child(s, 'properties', 'answer', 'oneOf', 2, 'properties', 'action')['enum'] = [
          'fold',
          'check',
          'call',
          'bet',
        ]),
    ],
  ];
  for (const [name, mutate] of mutants) {
    const copy = editable();
    mutate(copy);
    assert.notDeepEqual(problemsWith(compileMutant(copy)), [], `${name} was not caught`);
  }
  console.log(
    '      proved (exhaustive over every bundled option and action); numeric answers: examples at each ' +
      `question's value and both band edges (${values.length} non-zero); ${bodies.length} bodies through the ` +
      `validator and the route; ${mutants.length} mutants caught`,
  );
});

/**
 * Every number the API reads from a request, through the validator production uses. Coercion turns the
 * string "Infinity" (and "1e400") into a non-finite number, and only a `minimum` and `maximum` that Ajv
 * actually applies to it refuse it, so each numeric field must carry both and each must be seen to refuse.
 */

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ALL_SCHEMAS, wsClientMessageSchema } from '@prl/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { buildApp } from '../../src/app.ts';
import { loadConfig } from '../../src/config.ts';
import { closeDatabase, configureDatabase } from '../../src/db.ts';
import { registerApiRoutes } from '../../src/routes/index.ts';
import { closeSharedPool } from '../../src/workers/pool.ts';
import { compileFrameValidator } from '../../src/ws/hub.ts';

type Json = Record<string, unknown>;
type Validate = ((body: unknown) => boolean) & { errors?: unknown };

/** Spellings a JSON body can carry that coerce, or parse, to a non-finite number. */
const NON_FINITE: readonly unknown[] = [
  'Infinity',
  '-Infinity',
  ' Infinity',
  ['Infinity'],
  ['-Infinity'],
  '1e400',
  '-1e400',
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
];

let app: FastifyInstance;
let compile: (schema: Json) => Validate;
const routeSchemas: { where: string; schema: unknown }[] = [];

before(async () => {
  // The pool is lazy and nothing here queries it, so the unreachable URL is never dialled.
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://unused:unused@127.0.0.1:1/unused',
    PUBLIC_WEB_ORIGIN: 'http://localhost:3000',
    SESSION_COOKIE_SECRET: 'Zk7pQ2vR9tX4bN6mL1sD8gH3jF5wC0yA',
    RATE_LIMIT_MAX: '5000',
  });
  configureDatabase(config);
  app = await buildApp({
    config,
    database: { ping: async () => ({ ok: true }), close: async () => undefined },
  });
  app.addHook('onRoute', (route) => {
    const schema = route.schema as Json | undefined;
    for (const part of ['body', 'querystring', 'params'] as const) {
      if (schema?.[part] !== undefined)
        routeSchemas.push({ where: `${String(route.method)} ${route.url} ${part}`, schema: schema[part] });
    }
  });
  let captured: FastifyRequest | null = null;
  app.get('/api/v1/test-validator', (request, reply) => {
    captured = request;
    void reply.send({});
  });
  await registerApiRoutes(app);
  await app.inject({ method: 'GET', url: '/api/v1/test-validator' });
  const request = captured as FastifyRequest | null;
  assert.ok(request !== null, 'the capture route did not run');
  compile = (schema) => request.compileValidationSchema(schema, 'body') as Validate;
});

after(async () => {
  await app.close();
  await closeSharedPool();
  await closeDatabase(1_000);
});

const BY_ID = new Map<string, unknown>(ALL_SCHEMAS.map((schema) => [`${schema.$id}#`, schema]));

/** Every `integer` or `number` node reachable from `root`, following `prl:` references. */
function numericNodes(
  root: unknown,
  where: string,
  seen = new Set<unknown>(),
): { where: string; node: Json }[] {
  if (typeof root !== 'object' || root === null || seen.has(root)) return [];
  seen.add(root);
  if (Array.isArray(root))
    return root.flatMap((item, index) => numericNodes(item, `${where}[${index}]`, seen));
  const node = root as Json;
  const found: { where: string; node: Json }[] = [];
  if (typeof node['$ref'] === 'string') {
    const target = BY_ID.get(node['$ref']);
    assert.ok(target !== undefined, `${where}: unresolved $ref ${node['$ref']}`);
    found.push(...numericNodes(target, `${where} -> ${node['$ref']}`, seen));
  }
  const types = [node['type']].flat();
  if (types.includes('integer') || types.includes('number')) found.push({ where, node });
  for (const [key, value] of Object.entries(node))
    found.push(...numericNodes(value, `${where}.${key}`, seen));
  return found;
}

function allNumericNodes(): { where: string; node: Json }[] {
  const nodes = routeSchemas.flatMap(({ where, schema }) => numericNodes(schema, where));
  nodes.push(...numericNodes(wsClientMessageSchema, 'ws frame'));
  return nodes;
}

test('every numeric field the API reads is bounded on both sides and refuses each non-finite spelling', () => {
  const nodes = allNumericNodes();
  assert.ok(routeSchemas.length >= 20, `${routeSchemas.length} route schemas collected`);
  assert.ok(nodes.length >= 30, `${nodes.length} numeric fields found`);
  const problems: string[] = [];
  for (const { where, node } of nodes) {
    const { minimum, maximum } = node;
    if (!Number.isFinite(minimum) || !Number.isFinite(maximum)) {
      problems.push(`${where}: bounds ${String(minimum)}..${String(maximum)}`);
      continue;
    }
    const validate = compile({ type: 'object', required: ['v'], properties: { v: node } });
    const lowest = { v: minimum };
    if (!validate(lowest) || lowest.v !== minimum) problems.push(`${where}: its own minimum was refused`);
    const highest = { v: String(maximum) };
    if (!validate(highest) || highest.v !== maximum) problems.push(`${where}: "${maximum}" did not coerce`);
    for (const sent of NON_FINITE) {
      const body = { v: structuredClone(sent) };
      if (validate(body)) problems.push(`${where}: ${JSON.stringify(sent)} accepted as ${String(body.v)}`);
    }
  }
  assert.deepEqual(problems, []);
  console.log(
    `      examples (${nodes.length} numeric fields across ${routeSchemas.length} route schemas and the ` +
      `socket frame, ${NON_FINITE.length} non-finite spellings each)`,
  );
});

test('a socket frame whose bet size is not finite is refused before the router sees it', () => {
  const validateFrame = compileFrameValidator(app);
  const frame = (to: unknown): Json => ({
    type: 'action',
    actionId: 'req_0123456789abcdef',
    expectedSequence: 3,
    requestId: 'req_fedcba9876543210',
    action: { type: 'bet', to },
  });
  const taken = validateFrame(frame(40));
  assert.ok(taken.ok, `a finite bet was refused: ${JSON.stringify(taken)}`);
  for (const sent of NON_FINITE) {
    const outcome = validateFrame(frame(structuredClone(sent)));
    assert.equal(outcome.ok, false, `a bet to ${JSON.stringify(sent)} reached the router`);
  }
});

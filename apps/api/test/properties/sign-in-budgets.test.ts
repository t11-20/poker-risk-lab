/**
 * Invariant 29: sign-in budgets are not charged to a bystander. Seeded request scripts over route x origin
 * x cookie state x query validity x count around each limit, checked against a ledger kept here from the
 * stated rules. The failure budget is private to `createAuthRoutes`, so it is read back by draining it:
 * forcing failures until the first 429 and comparing how many got through with the ledger. Aborts go over a
 * real socket on port 0, since `app.inject` never fires `onRequestAbort`.
 */

import assert from 'node:assert/strict';
import net from 'node:net';
import { describe, it, mock } from 'node:test';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { buildApp } from '../../src/app.ts';
import { OIDC_ATTEMPT_TTL_MS } from '../../src/auth/oidc.ts';
import { OutcomeBudget } from '../../src/plugins/outcome-budget.ts';
import {
  ATTEMPT_COOKIE,
  assertSignerAgrees,
  authApp,
  cookieSafe,
  errorCode,
  type Gate,
  type HoldPoint,
  hmacSign,
  intBelow,
  mulberry32,
  OTHER_SECRET,
  pick,
  SECRET,
  SESSION_COOKIE,
  type SteerableParty,
  stubDatabase,
  testConfig,
  verifiedToken,
} from './sign-in-budgets-harness.ts';

const START = '/api/v1/auth/oidc/start';
const CALLBACK = '/api/v1/auth/oidc/callback';
const VICTIM = '198.51.100.7';
const NEIGHBOUR = '203.0.113.9';

/** The OIDC ceiling's and failure budget's window: `RATE_LIMIT_OIDC_WINDOW_MS`'s default. */
const DEFAULT_WINDOW_MS = 60_000;

/**
 * Non-navigation `Sec-Fetch-Dest` values, the guard being an allowlist of `document` and the empty
 * string. Drawn from three pools: common subresource loads, the rarer destinations of the Fetch
 * standard, and invented tokens no browser sends, so a denylist of the first two is still caught.
 */
const COMMON_DESTS = [
  'image',
  'script',
  'style',
  'iframe',
  'frame',
  'empty',
  'font',
  'audio',
  'video',
  'track',
  'object',
  'embed',
  'worker',
  'manifest',
] as const;
const RARE_DESTS = [
  'json',
  'xslt',
  'audioworklet',
  'paintworklet',
  'sharedworker',
  'serviceworker',
  'report',
  'webidentity',
  'speculationrules',
] as const;
const DEST_LETTERS = 'abcdefghijklmnopqrstuvwxyz-';

type DestPool = 'common' | 'rare' | 'invented';

function subresourceDest(next: () => number): { readonly dest: string; readonly pool: DestPool } {
  const roll = next();
  if (roll < 0.45) return { dest: pick(next, COMMON_DESTS), pool: 'common' };
  if (roll < 0.7) return { dest: pick(next, RARE_DESTS), pool: 'rare' };
  // Case variants of the one admitted value, and random tokens; the guard compares exactly.
  let dest = pick(next, ['Document', 'DOCUMENT', 'documents', 'navigate', '']);
  while (dest === '' || dest === 'document') {
    dest = '';
    const length = 1 + intBelow(next, 16);
    for (let index = 0; index < length; index += 1) dest += pick(next, [...DEST_LETTERS]);
  }
  return { dest, pool: 'invented' };
}

/**
 * Drawn independently of the destination, since a real `<img>` load sends no `Origin` and a sibling
 * subdomain sends `same-site`. The guard must not lean on either.
 */
const SUBRESOURCE_ORIGINS = [
  null,
  'https://evil.test',
  'https://www.example.test',
  'http://localhost:3000',
  'null',
] as const;
const SUBRESOURCE_SITES = [null, 'cross-site', 'same-site', 'same-origin', 'none'] as const;
const SUBRESOURCE_MODES = [null, 'no-cors', 'cors', 'same-origin'] as const;

function subresourceHeaders(next: () => number): {
  readonly headers: Record<string, string>;
  readonly reach: readonly string[];
} {
  const { dest, pool } = subresourceDest(next);
  const origin = pick(next, SUBRESOURCE_ORIGINS);
  const site = pick(next, SUBRESOURCE_SITES);
  const mode = pick(next, SUBRESOURCE_MODES);
  const headers: Record<string, string> = { 'sec-fetch-dest': dest };
  if (origin !== null) headers['origin'] = origin;
  if (site !== null) headers['sec-fetch-site'] = site;
  if (mode !== null) headers['sec-fetch-mode'] = mode;
  return {
    headers,
    reach: [
      `dest pool:${pool}`,
      `origin:${origin ?? 'absent'}`,
      `site:${site ?? 'absent'}`,
      `mode:${mode ?? 'absent'}`,
    ],
  };
}

type Route = 'start' | 'callback';

interface Attempt {
  readonly state: string;
  readonly cookie: string;
}

/** What the rules say about one request, decided when it is drawn and never from the response. */
interface Step {
  readonly kind: string;
  readonly route: Route;
  readonly address: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly cookies: Record<string, string>;
  readonly failStart: boolean;
  /** A subresource load is refused above the route limiter, so it spends no ceiling. */
  readonly spendsCeiling: boolean;
  /** Past the schema, so the budgets are consulted. */
  readonly reachesBudgets: boolean;
  /** Charged to the failure budget if admitted: the caller proved the cookie or entered the start. */
  readonly charges: boolean;
  readonly admittedStatus: number;
  readonly admittedCodes: readonly string[];
  readonly opensAttempt: boolean;
  readonly redeems: Attempt | null;
  readonly consumes: Attempt | null;
  /** Reach counters for what was drawn, beyond the kind. */
  readonly reach?: readonly string[];
}

/**
 * One fixed window as the rules state it, on the (possibly mocked) `Date.now()`: the first count made
 * while none is open opens it for `windowMs`; outside it the count is zero.
 */
interface Tally {
  count: number;
  opened: number;
}

function tally(): Tally {
  return { count: 0, opened: Number.NEGATIVE_INFINITY };
}

function live(entry: Tally, windowMs: number): number {
  return Date.now() - entry.opened < windowMs ? entry.count : 0;
}

function add(entry: Tally, windowMs: number): void {
  const now = Date.now();
  if (now - entry.opened >= windowMs) {
    entry.opened = now;
    entry.count = 1;
  } else entry.count += 1;
}

/** A credit outside an open window gives nothing back, so none can be banked. */
function giveBack(entry: Tally, windowMs: number): void {
  if (Date.now() - entry.opened < windowMs) entry.count = Math.max(0, entry.count - 1);
}

interface Ledger {
  readonly failures: Tally;
  /** Windowed on the attempt TTL, with the ceiling's maximum. */
  readonly unredeemed: Tally;
  readonly ceiling: Record<Route, Tally>;
}

function newLedger(): Ledger {
  return { failures: tally(), unredeemed: tally(), ceiling: { start: tally(), callback: tally() } };
}

const NAVIGATION_HEADERS: readonly Record<string, string>[] = [
  {},
  { 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'cross-site' },
  { 'sec-fetch-dest': 'document', 'sec-fetch-site': 'same-origin' },
  { 'sec-fetch-dest': '' },
  { referer: 'https://evil.test/', origin: 'https://evil.test', 'sec-fetch-dest': 'document' },
];

function sessionCookieState(next: () => number): Record<string, string> {
  switch (intBelow(next, 3)) {
    case 0:
      return {};
    case 1:
      return { [SESSION_COOKIE]: cookieSafe(next, 8 + intBelow(next, 40)) };
    default:
      return { [SESSION_COOKIE]: hmacSign(cookieSafe(next, 43), SECRET) };
  }
}

function callbackUrl(query: Record<string, string>): string {
  const search = new URLSearchParams(query).toString();
  return search === '' ? CALLBACK : `${CALLBACK}?${search}`;
}

const INVALID_REDIRECTS = [
  'https://evil.test/x',
  '//evil.test/x',
  '/\\evil.test',
  'relative/path',
  `/${'a'.repeat(256)}`,
  '/a b',
  '/<script>',
];

function invalidCallbackQuery(next: () => number): Record<string, string> {
  switch (intBelow(next, 5)) {
    case 0:
      return {};
    case 1:
      return { state: cookieSafe(next, 1 + intBelow(next, 7)) };
    case 2:
      return { state: cookieSafe(next, 257) };
    case 3:
      return { state: cookieSafe(next, 16), unexpected: 'x' };
    default:
      return { state: cookieSafe(next, 16), code: '' };
  }
}

/** A forged attempt cookie whose packed state matches the query, so only the signature is wrong. */
function forgedAttempt(next: () => number, real: Attempt | undefined): Attempt {
  const state = cookieSafe(next, 43);
  const packed = `${state}.${cookieSafe(next, 43)}`;
  switch (intBelow(next, 4)) {
    case 0:
      return { state, cookie: packed };
    case 1:
      return { state, cookie: hmacSign(packed, OTHER_SECRET) };
    case 2: {
      const signed = hmacSign(packed, SECRET);
      return { state, cookie: `${signed.slice(0, -1)}${signed.endsWith('A') ? 'B' : 'A'}` };
    }
    default: {
      if (real === undefined) return { state, cookie: `${packed}.${cookieSafe(next, 43)}` };
      return {
        state: real.state,
        cookie: `${real.cookie.slice(0, -2)}${real.cookie.endsWith('xx') ? 'yy' : 'xx'}`,
      };
    }
  }
}

interface World {
  readonly outstanding: Map<string, Attempt[]>;
  readonly consumed: Map<string, Attempt[]>;
}

function base(
  kind: string,
  route: Route,
  address: string,
  next: () => number,
): Pick<Step, 'kind' | 'route' | 'address' | 'failStart' | 'opensAttempt' | 'redeems' | 'consumes'> & {
  headers: Record<string, string>;
  cookies: Record<string, string>;
} {
  return {
    kind,
    route,
    address,
    headers: { ...pick(next, NAVIGATION_HEADERS) },
    cookies: sessionCookieState(next),
    failStart: false,
    opensAttempt: false,
    redeems: null,
    consumes: null,
  };
}

const HOSTILE_KINDS = [
  'subresource-start',
  'subresource-callback',
  'schema-start',
  'schema-callback',
  'no-cookie-callback',
  'forged-cookie-callback',
  'wrong-state-callback',
  'replayed-callback',
] as const;

const LEGIT_KINDS = [
  'start-ok',
  'callback-ok',
  'callback-no-code',
  'callback-refused',
  'callback-nonce-mismatch',
  'start-unreachable',
] as const;

type Kind = (typeof HOSTILE_KINDS)[number] | (typeof LEGIT_KINDS)[number];

/** Falls back to an unconditioned kind when the drawn one needs an attempt that does not exist. */
function drawStep(next: () => number, world: World, address: string, kind: Kind): Step {
  const outstanding = world.outstanding.get(address) ?? [];
  const consumed = world.consumed.get(address) ?? [];
  const needsOutstanding =
    kind === 'wrong-state-callback' ||
    kind === 'callback-ok' ||
    kind === 'callback-no-code' ||
    kind === 'callback-refused' ||
    kind === 'callback-nonce-mismatch';
  if (needsOutstanding && outstanding.length === 0) return drawStep(next, world, address, 'start-ok');
  if (kind === 'replayed-callback' && consumed.length === 0) {
    return drawStep(next, world, address, 'no-cookie-callback');
  }
  const attempt = outstanding[intBelow(next, outstanding.length)];
  const refused = {
    reachesBudgets: true,
    charges: false,
    opensAttempt: false,
    redeems: null,
    consumes: null,
  };

  switch (kind) {
    case 'subresource-start':
    case 'subresource-callback': {
      const route: Route = kind === 'subresource-start' ? 'start' : 'callback';
      const step = base(kind, route, address, next);
      const url =
        route === 'start' ? `${START}${next() < 0.5 ? '' : '?redirectAfter=%2Fplay'}` : `${CALLBACK}`;
      const drawn = subresourceHeaders(next);
      return {
        ...step,
        url,
        headers: drawn.headers,
        reach: drawn.reach,
        spendsCeiling: false,
        reachesBudgets: false,
        charges: false,
        admittedStatus: 400,
        admittedCodes: ['invalid_request'],
      };
    }
    case 'schema-start':
      return {
        ...base(kind, 'start', address, next),
        url:
          next() < 0.8
            ? `${START}?redirectAfter=${encodeURIComponent(pick(next, INVALID_REDIRECTS))}`
            : `${START}?next=%2Fplay`,
        spendsCeiling: true,
        reachesBudgets: false,
        charges: false,
        admittedStatus: 400,
        admittedCodes: ['invalid_request'],
      };
    case 'schema-callback':
      return {
        ...base(kind, 'callback', address, next),
        url: callbackUrl(invalidCallbackQuery(next)),
        spendsCeiling: true,
        reachesBudgets: false,
        charges: false,
        admittedStatus: 400,
        admittedCodes: ['invalid_request'],
      };
    case 'no-cookie-callback': {
      const variant = intBelow(next, 4);
      const query: Record<string, string> = { state: cookieSafe(next, 8 + intBelow(next, 50)) };
      if (variant !== 1) query['code'] = `${next() < 0.5 ? 'refuse' : 'good'}-${cookieSafe(next, 12)}`;
      if (variant === 2) query['error'] = 'access_denied';
      if (variant === 3) query['iss'] = 'https://other-idp.example.test';
      return {
        ...base(kind, 'callback', address, next),
        ...refused,
        url: callbackUrl(query),
        spendsCeiling: true,
        admittedStatus: variant >= 2 ? 502 : 400,
        admittedCodes: variant >= 2 ? ['oidc_exchange_failed'] : ['oidc_state_mismatch'],
      };
    }
    case 'forged-cookie-callback': {
      const forged = forgedAttempt(next, attempt);
      const step = base(kind, 'callback', address, next);
      return {
        ...step,
        ...refused,
        url: callbackUrl({ state: forged.state, code: `good-${cookieSafe(next, 8)}` }),
        cookies: { ...step.cookies, [ATTEMPT_COOKIE]: forged.cookie },
        spendsCeiling: true,
        admittedStatus: 400,
        admittedCodes: ['oidc_state_mismatch'],
      };
    }
    case 'wrong-state-callback':
    case 'replayed-callback': {
      const held = kind === 'replayed-callback' ? pick(next, consumed) : attempt;
      assert.ok(held !== undefined);
      const state = kind === 'replayed-callback' ? held.state : cookieSafe(next, 43);
      const step = base(kind, 'callback', address, next);
      return {
        ...step,
        ...refused,
        url: callbackUrl({ state, code: `good-${cookieSafe(next, 8)}` }),
        cookies: { ...step.cookies, [ATTEMPT_COOKIE]: held.cookie },
        spendsCeiling: true,
        admittedStatus: 400,
        admittedCodes: ['oidc_state_mismatch'],
      };
    }
    case 'start-ok':
    case 'start-unreachable': {
      const ok = kind === 'start-ok';
      return {
        ...base(kind, 'start', address, next),
        url: next() < 0.5 ? START : `${START}?redirectAfter=%2Fplay`,
        failStart: !ok,
        spendsCeiling: true,
        reachesBudgets: true,
        charges: !ok,
        admittedStatus: ok ? 303 : 500,
        admittedCodes: ok ? [] : ['internal_error'],
        opensAttempt: ok,
      };
    }
    case 'callback-ok':
    case 'callback-no-code':
    case 'callback-refused':
    case 'callback-nonce-mismatch': {
      assert.ok(attempt !== undefined);
      const query: Record<string, string> = { state: attempt.state };
      if (kind === 'callback-ok') query['code'] = `good-${cookieSafe(next, 12)}`;
      if (kind === 'callback-refused') query['code'] = `refuse-${cookieSafe(next, 12)}`;
      // The provider answers with a token minted for another attempt, so its nonce is refused: a 4xx
      // after the cookie was proved, which the caller pays for like any other failure.
      if (kind === 'callback-nonce-mismatch') query['code'] = `swapped-${cookieSafe(next, 12)}`;
      const step = base(kind, 'callback', address, next);
      const outcome = {
        'callback-ok': { status: 303, codes: [] },
        'callback-no-code': { status: 502, codes: ['oidc_exchange_failed'] },
        'callback-refused': { status: 500, codes: ['internal_error'] },
        'callback-nonce-mismatch': { status: 400, codes: ['oidc_state_mismatch'] },
      }[kind];
      return {
        ...step,
        url: callbackUrl(query),
        cookies: { ...step.cookies, [ATTEMPT_COOKIE]: attempt.cookie },
        spendsCeiling: true,
        reachesBudgets: true,
        charges: kind !== 'callback-ok',
        admittedStatus: outcome.status,
        admittedCodes: outcome.codes,
        redeems: kind === 'callback-ok' ? attempt : null,
        consumes: attempt,
      };
    }
  }
}

interface Limits {
  readonly ceiling: number;
  readonly failures: number;
  /** The ceiling's and the failure budget's window. The unredeemed budget's is the attempt TTL. */
  readonly windowMs: number;
}

interface Observed {
  readonly status: number;
  readonly refusedBy: 'ceiling' | 'failures' | 'unredeemed' | null;
}

function ledgerFor(ledgers: Map<string, Ledger>, address: string): Ledger {
  const ledger = ledgers.get(address) ?? newLedger();
  ledgers.set(address, ledger);
  return ledger;
}

/** The budgets a `preHandler` consults, in the order the routes declare them. */
function budgetRefusal(ledger: Ledger, limits: Limits, step: Step): Observed['refusedBy'] {
  if (!step.reachesBudgets) return null;
  if (live(ledger.failures, limits.windowMs) >= limits.failures) return 'failures';
  if (step.route === 'start' && live(ledger.unredeemed, OIDC_ATTEMPT_TTL_MS) >= limits.ceiling) {
    return 'unredeemed';
  }
  return null;
}

/** What an admitted step leaves behind, by the rules alone. `opened` is null when nobody read the reply. */
function advance(
  ledger: Ledger,
  limits: Limits,
  world: World,
  step: Step,
  opened: Attempt | null,
  charged: boolean,
): void {
  if (charged) add(ledger.failures, limits.windowMs);
  if (step.opensAttempt) {
    add(ledger.unredeemed, OIDC_ATTEMPT_TTL_MS);
    if (opened !== null) {
      world.outstanding.set(step.address, [...(world.outstanding.get(step.address) ?? []), opened]);
    }
  }
  if (step.consumes !== null) {
    const spent = step.consumes;
    world.outstanding.set(
      step.address,
      (world.outstanding.get(step.address) ?? []).filter((held) => held !== spent),
    );
    world.consumed.set(step.address, [...(world.consumed.get(step.address) ?? []), spent]);
  }
  if (step.redeems !== null) giveBack(ledger.unredeemed, OIDC_ATTEMPT_TTL_MS);
}

/** Sends one step, checks it against the ledger, then advances the ledger by the rules alone. */
async function run(
  app: FastifyInstance,
  steer: SteerableParty,
  limits: Limits,
  ledgers: Map<string, Ledger>,
  world: World,
  step: Step,
  context: string,
): Promise<Observed> {
  const ledger = ledgerFor(ledgers, step.address);
  steer.failStarts = step.failStart;
  const response: LightMyRequestResponse = await app.inject({
    method: 'GET',
    url: step.url,
    headers: step.headers,
    cookies: step.cookies,
    remoteAddress: step.address,
  });
  const where = `${context} ${step.kind} ${step.url.slice(0, 80)} -> ${response.statusCode} ${response.body.slice(0, 120)}`;

  let refusedBy: Observed['refusedBy'] = null;
  if (step.spendsCeiling) {
    const ceiling = ledger.ceiling[step.route];
    add(ceiling, limits.windowMs);
    assert.equal(
      response.headers['x-ratelimit-remaining'],
      String(Math.max(0, limits.ceiling - ceiling.count)),
      `the ${step.route} ceiling read back a different count than the ledger: ${where}`,
    );
    if (ceiling.count > limits.ceiling) refusedBy = 'ceiling';
  } else {
    assert.equal(
      response.headers['x-ratelimit-remaining'],
      undefined,
      `a subresource load reached the route limiter and spent the victim's ceiling: ${where}`,
    );
  }
  refusedBy ??= budgetRefusal(ledger, limits, step);

  if (refusedBy !== null) {
    assert.equal(response.statusCode, 429, `the ledger says ${refusedBy} refuses this: ${where}`);
    assert.equal(errorCode(response.body), 'rate_limited', where);
    return { status: 429, refusedBy };
  }
  assert.equal(response.statusCode, step.admittedStatus, `the ledger admits this: ${where}`);
  if (step.admittedCodes.length > 0) {
    assert.ok(step.admittedCodes.includes(errorCode(response.body)), `unexpected error code: ${where}`);
  }

  let opened: Attempt | null = null;
  if (step.opensAttempt) {
    const state = new URL(String(response.headers['location'])).searchParams.get('state');
    const cookie = response.cookies.find((entry) => entry.name === ATTEMPT_COOKIE)?.value;
    assert.ok(state !== null && cookie !== undefined, `a 303 start carries a state and a cookie: ${where}`);
    opened = { state, cookie };
  }
  if (step.redeems !== null) {
    assert.ok(
      response.cookies.some((entry) => entry.name === SESSION_COOKIE && entry.value !== ''),
      `a completed sign-in issued no session: ${where}`,
    );
  }
  advance(ledger, limits, world, step, opened, step.charges);
  return { status: response.statusCode, refusedBy: null };
}

/** Forces failed starts until the first 429 and returns how many got through. */
async function drain(
  app: FastifyInstance,
  steer: SteerableParty,
  limits: Limits,
  ledgers: Map<string, Ledger>,
  world: World,
  address: string,
  next: () => number,
  context: string,
): Promise<{ admitted: number; refusedBy: Observed['refusedBy'] }> {
  let admitted = 0;
  for (let round = 0; round <= limits.failures; round += 1) {
    const step = drawStep(next, world, address, 'start-unreachable');
    const observed = await run(app, steer, limits, ledgers, world, step, `${context} drain`);
    if (observed.status === 429) return { admitted, refusedBy: observed.refusedBy };
    admitted += 1;
  }
  return { admitted, refusedBy: null };
}

/** The failures the ledger says are left before the budget refuses. */
function failuresLeft(ledgers: Map<string, Ledger>, limits: Limits, address: string): number {
  return Math.max(0, limits.failures - live(ledgerFor(ledgers, address).failures, limits.windowMs));
}

describe('P20 / invariant 29: a bystander cannot spend an address’s failed-outcome budget', () => {
  const SEEDS = 60;

  it('property-tested (60 seeded scripts of 24-44 OIDC requests, seeds 1-60): hostile requests charge nothing', async () => {
    const reach = new Map<string, number>();
    const bump = (key: string) => reach.set(key, (reach.get(key) ?? 0) + 1);
    let cases = 0;

    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const next = mulberry32(seed);
      const limits: Limits = { ceiling: 200, failures: 1 + intBelow(next, 4), windowMs: DEFAULT_WINDOW_MS };
      const { app, steer } = await authApp(
        testConfig({
          RATE_LIMIT_OIDC_MAX: String(limits.ceiling),
          RATE_LIMIT_OIDC_FAILURE_MAX: String(limits.failures),
        }),
      );
      try {
        const ledgers = new Map<string, Ledger>();
        const world: World = { outstanding: new Map(), consumed: new Map() };
        const length = 24 + intBelow(next, 21);
        for (let index = 0; index < length; index += 1) {
          const address = next() < 0.85 ? VICTIM : NEIGHBOUR;
          const hostile = next() < 0.6;
          const kind: Kind = hostile ? pick(next, HOSTILE_KINDS) : pick(next, LEGIT_KINDS);
          const step = drawStep(next, world, address, kind);
          const before = limits.failures - failuresLeft(ledgers, limits, address);
          const observed = await run(app, steer, limits, ledgers, world, step, `seed ${seed} #${index}`);
          cases += 1;
          bump(`kind:${step.kind}`);
          for (const drawn of step.reach ?? []) bump(drawn);
          if (hostile && step.kind === kind) {
            if (before === limits.failures - 1) bump('hostile one charge from lockout');
            if (observed.refusedBy === 'failures') bump('hostile refused by an exhausted budget');
          }
          if (step.charges && observed.refusedBy === null) {
            bump('chargeable failure admitted');
            if (observed.status >= 400 && observed.status < 500) bump('chargeable 4xx admitted');
          }
        }

        for (const address of ledgers.keys()) {
          const expected = failuresLeft(ledgers, limits, address);
          const result = await drain(app, steer, limits, ledgers, world, address, next, `seed ${seed}`);
          assert.equal(
            result.admitted,
            expected,
            `seed ${seed} ${address}: the failure budget had ${result.admitted} failures left; the ledger, ` +
              `which charged none of the hostile requests, says ${expected}`,
          );
          assert.equal(
            result.refusedBy,
            'failures',
            `seed ${seed}: the drain was stopped by ${result.refusedBy}`,
          );
          bump('drained');
        }
      } finally {
        await app.close();
      }
    }

    const floors: Record<string, number> = {
      'hostile one charge from lockout': 60,
      'hostile refused by an exhausted budget': 60,
      'chargeable failure admitted': 60,
      'chargeable 4xx admitted': 30,
      drained: SEEDS,
    };
    for (const kind of [...HOSTILE_KINDS, ...LEGIT_KINDS]) floors[`kind:${kind}`] = 40;
    for (const pool of ['common', 'rare', 'invented']) floors[`dest pool:${pool}`] = 40;
    for (const origin of SUBRESOURCE_ORIGINS) floors[`origin:${origin ?? 'absent'}`] = 30;
    for (const site of SUBRESOURCE_SITES) floors[`site:${site ?? 'absent'}`] = 30;
    for (const mode of SUBRESOURCE_MODES) floors[`mode:${mode ?? 'absent'}`] = 30;
    for (const [key, floor] of Object.entries(floors)) {
      const count = reach.get(key) ?? 0;
      assert.ok(count >= floor, `reach "${key}" was ${count}, under its floor of ${floor} (${cases} cases)`);
    }
  });
});

describe('P20 / invariant 29: the cohort ceiling and the failed-outcome budget are different counters', () => {
  const SEEDS = 30;

  it('property-tested (30 seeds, seeds 101-130): more than F sign-ins complete, then exactly F failures, then the rest of the ceiling', async () => {
    let pastBudgetSize = 0;
    let ceilingsReached = 0;
    for (let seed = 101; seed < 101 + SEEDS; seed += 1) {
      const next = mulberry32(seed);
      const failures = 1 + intBelow(next, 4);
      const learners = failures + 1 + intBelow(next, 6);
      const early = intBelow(next, failures);
      const limits: Limits = {
        ceiling: learners * 2 + failures * 2 + 2,
        failures,
        windowMs: DEFAULT_WINDOW_MS,
      };
      const { app, steer } = await authApp(
        testConfig({
          RATE_LIMIT_OIDC_MAX: String(limits.ceiling),
          RATE_LIMIT_OIDC_FAILURE_MAX: String(failures),
        }),
      );
      try {
        const ledgers = new Map<string, Ledger>();
        const world: World = { outstanding: new Map(), consumed: new Map() };
        // Sign-ins and fewer than F failures, shuffled; none of them may be refused.
        const plan: ('learner' | 'failure')[] = [
          ...new Array<'learner'>(learners).fill('learner'),
          ...new Array<'failure'>(early).fill('failure'),
        ];
        for (let index = plan.length - 1; index > 0; index -= 1) {
          const swap = intBelow(next, index + 1);
          [plan[index], plan[swap]] = [plan[swap] ?? 'learner', plan[index] ?? 'learner'];
        }
        let completed = 0;
        for (const [index, entry] of plan.entries()) {
          const context = `seed ${seed} #${index}`;
          if (entry === 'failure') {
            const kind = pick(next, [
              'start-unreachable',
              'callback-no-code',
              'callback-refused',
              'callback-nonce-mismatch',
            ] as const);
            if (kind !== 'start-unreachable') {
              await run(
                app,
                steer,
                limits,
                ledgers,
                world,
                drawStep(next, world, VICTIM, 'start-ok'),
                context,
              );
            }
            const observed = await run(
              app,
              steer,
              limits,
              ledgers,
              world,
              drawStep(next, world, VICTIM, kind),
              context,
            );
            assert.equal(observed.refusedBy, null, `${context}: an early failure was refused`);
            continue;
          }
          const start = await run(
            app,
            steer,
            limits,
            ledgers,
            world,
            drawStep(next, world, VICTIM, 'start-ok'),
            context,
          );
          const back = await run(
            app,
            steer,
            limits,
            ledgers,
            world,
            drawStep(next, world, VICTIM, 'callback-ok'),
            context,
          );
          assert.equal(start.status, 303, `${context}: learner start refused`);
          assert.equal(back.status, 303, `${context}: learner callback refused`);
          completed += 1;
        }
        assert.equal(completed, learners, `seed ${seed}: ${completed} of ${learners} learners completed`);
        pastBudgetSize += learners - failures;

        const result = await drain(app, steer, limits, ledgers, world, VICTIM, next, `seed ${seed}`);
        assert.equal(
          result.admitted,
          failures - early,
          `seed ${seed}: after ${learners} completed sign-ins and ${early} failures, ${result.admitted} more ` +
            `failures were admitted where ${failures - early} should be; a completed sign-in was charged as a failure`,
        );
        assert.equal(
          result.refusedBy,
          'failures',
          `seed ${seed}: the drain was stopped by ${result.refusedBy}`,
        );

        // The failure budget is spent, yet a request the schema refuses still reaches only the ceiling,
        // which must hold exactly what the ledger left in it.
        for (const kind of ['schema-start', 'schema-callback'] as const) {
          const route: Route = kind === 'schema-start' ? 'start' : 'callback';
          const room = limits.ceiling - live(ledgerFor(ledgers, VICTIM).ceiling[route], limits.windowMs);
          let admitted = 0;
          for (let round = 0; round <= room; round += 1) {
            const step = drawStep(next, world, VICTIM, kind);
            const observed = await run(app, steer, limits, ledgers, world, step, `seed ${seed} ceiling`);
            if (observed.status === 429) {
              assert.equal(
                observed.refusedBy,
                'ceiling',
                `seed ${seed}: ${route} refused by ${observed.refusedBy}`,
              );
              break;
            }
            admitted += 1;
          }
          assert.equal(admitted, room, `seed ${seed}: the ${route} ceiling admitted ${admitted} of ${room}`);
          ceilingsReached += 1;
        }
      } finally {
        await app.close();
      }
    }
    assert.ok(
      pastBudgetSize >= 60,
      `only ${pastBudgetSize} sign-ins completed beyond the failure budget's size`,
    );
    assert.ok(ceilingsReached >= SEEDS * 2, `only ${ceilingsReached} ceilings were driven to a refusal`);
  });
});

const CALLBACK_HOSTILE_KINDS = [
  'subresource-callback',
  'schema-callback',
  'no-cookie-callback',
  'forged-cookie-callback',
  'wrong-state-callback',
  'replayed-callback',
] as const satisfies readonly Kind[];

const FAILING_KINDS = [
  'start-unreachable',
  'callback-no-code',
  'callback-refused',
  'callback-nonce-mismatch',
] as const satisfies readonly Kind[];

describe('P20 / invariant 29: unredeemed starts are a third counter, which outlives the ceiling’s window', () => {
  const SEEDS = 40;

  it('property-tested (40 seeds of 30-50 steps, seeds 301-340, mocked Date): starts are refused at the unredeemed maximum after the ceiling rolls, and only a completed sign-in gives one back', async () => {
    const reach = new Map<string, number>();
    const bump = (key: string) => reach.set(key, (reach.get(key) ?? 0) + 1);
    // Date only: the ceiling's store and both budgets read `Date.now()`, and real timers keep running.
    mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 });
    try {
      for (let seed = 301; seed < 301 + SEEDS; seed += 1) {
        const next = mulberry32(seed);
        const ceiling = 2 + intBelow(next, 5);
        const limits: Limits = {
          ceiling,
          failures: 1 + intBelow(next, ceiling - 1),
          windowMs: pick(next, [1_000, 2_000]),
        };
        const { app, steer } = await authApp(
          testConfig({
            RATE_LIMIT_OIDC_MAX: String(limits.ceiling),
            RATE_LIMIT_OIDC_FAILURE_MAX: String(limits.failures),
            RATE_LIMIT_OIDC_WINDOW_MS: String(limits.windowMs),
          }),
        );
        try {
          const ledgers = new Map<string, Ledger>();
          const ledger = ledgerFor(ledgers, VICTIM);
          const world: World = { outstanding: new Map(), consumed: new Map() };
          const atMax = () => live(ledger.unredeemed, OIDC_ATTEMPT_TTL_MS) >= limits.ceiling;
          const length = 30 + intBelow(next, 21);
          for (let index = 0; index < length; index += 1) {
            const context = `seed ${seed} #${index} ceiling ${limits.ceiling} window ${limits.windowMs}`;
            const roll = next();
            if (roll < 0.14) {
              const ttl = next() < 0.08;
              const by = ttl
                ? OIDC_ATTEMPT_TTL_MS
                : pick(next, [
                    limits.windowMs,
                    limits.windowMs + 1,
                    limits.windowMs - 1,
                    1,
                    intBelow(next, 999),
                  ]);
              const unredeemed = live(ledger.unredeemed, OIDC_ATTEMPT_TTL_MS);
              mock.timers.tick(by);
              if (by >= limits.windowMs && unredeemed > 0) {
                bump(
                  ttl ? 'attempt TTL elapsed with starts unredeemed' : 'ceiling rolled, starts unredeemed',
                );
              }
              // The rows expired. The fake store keeps them, so they are simply never presented again.
              if (ttl) world.outstanding.set(VICTIM, []);
              continue;
            }
            const kind: Kind =
              roll < 0.5
                ? 'start-ok'
                : roll < 0.65
                  ? 'callback-ok'
                  : roll < 0.85
                    ? pick(next, CALLBACK_HOSTILE_KINDS)
                    : pick(next, FAILING_KINDS);
            const step = drawStep(next, world, VICTIM, kind);
            const wasAtMax = atMax();
            const observed = await run(app, steer, limits, ledgers, world, step, context);
            bump(`kind:${step.kind}`);
            if (observed.refusedBy === 'unredeemed') bump('start refused by the unredeemed budget');
            if (observed.refusedBy === null && step.redeems !== null && wasAtMax) {
              bump('sign-in completed at the unredeemed maximum');
            }
            if (wasAtMax && step.route === 'callback' && step.redeems === null) {
              bump('other callback at the unredeemed maximum');
            }
          }

          // Read back: once the ceiling has rolled, exactly the starts the ledger leaves are admitted.
          mock.timers.tick(limits.windowMs);
          const room = limits.ceiling - live(ledger.unredeemed, OIDC_ATTEMPT_TTL_MS);
          let admitted = 0;
          for (let round = 0; round <= limits.ceiling; round += 1) {
            const step = drawStep(next, world, VICTIM, 'start-ok');
            const observed = await run(app, steer, limits, ledgers, world, step, `seed ${seed} read-back`);
            if (observed.status === 429) break;
            admitted += 1;
          }
          assert.equal(
            admitted,
            room,
            `seed ${seed}: ${admitted} starts admitted, the ledger leaves ${room}`,
          );
          bump('read back');
        } finally {
          await app.close();
        }
      }
    } finally {
      mock.timers.reset();
    }

    const floors: Record<string, number> = {
      'start refused by the unredeemed budget': 60,
      'sign-in completed at the unredeemed maximum': 20,
      'other callback at the unredeemed maximum': 60,
      'ceiling rolled, starts unredeemed': 60,
      'attempt TTL elapsed with starts unredeemed': 5,
      'read back': SEEDS,
    };
    for (const kind of ['start-ok', 'callback-ok', ...CALLBACK_HOSTILE_KINDS, ...FAILING_KINDS]) {
      floors[`kind:${kind}`] = 20;
    }
    for (const [key, floor] of Object.entries(floors)) {
      const count = reach.get(key) ?? 0;
      assert.ok(count >= floor, `reach "${key}" was ${count}, under its floor of ${floor}`);
    }
  });
});

const LOOPBACK = '127.0.0.1';

type AbortKind = 'cookie-less' | 'wrong-state' | 'forged-cookie' | 'genuine-cookie' | 'start';

interface AbortPlan {
  readonly step: Step;
  readonly hold: HoldPoint;
  readonly label: string;
}

/** Past the mark: the start marks on entering its handler, the callback once its cookie is accepted. */
function pastTheMark(hold: HoldPoint): boolean {
  return hold === 'authorize' || hold === 'exchange';
}

/** A failing genuine callback or start aborted before its mark is outside this draw; every other abort is in it. */
function drawAbort(
  next: () => number,
  world: World,
  ledger: Ledger,
  limits: Limits,
  kind: AbortKind,
): AbortPlan {
  const outstanding = (world.outstanding.get(LOOPBACK) ?? []).length > 0;
  let step: Step;
  let hold: HoldPoint = 'before-handler';
  switch (kind) {
    case 'cookie-less':
      step = drawStep(next, world, LOOPBACK, 'no-cookie-callback');
      break;
    case 'wrong-state':
      step = drawStep(next, world, LOOPBACK, outstanding ? 'wrong-state-callback' : 'no-cookie-callback');
      break;
    case 'forged-cookie':
      step = drawStep(next, world, LOOPBACK, 'forged-cookie-callback');
      break;
    case 'genuine-cookie':
      if (!outstanding) return drawAbort(next, world, ledger, limits, 'start');
      hold = pick(next, ['before-handler', 'consume', 'exchange', 'exchange'] as const);
      step = drawStep(
        next,
        world,
        LOOPBACK,
        hold === 'exchange'
          ? pick(next, ['callback-ok', 'callback-refused', 'callback-nonce-mismatch'])
          : 'callback-ok',
      );
      break;
    case 'start':
      hold = pick(next, ['before-handler', 'authorize'] as const);
      step = drawStep(
        next,
        world,
        LOOPBACK,
        hold === 'authorize' ? pick(next, ['start-ok', 'start-unreachable']) : 'start-ok',
      );
      break;
  }
  // A refused request never reaches a hold inside the handler.
  if (hold !== 'before-handler' && budgetRefusal(ledger, limits, step) !== null) hold = 'before-handler';
  const refused = budgetRefusal(ledger, limits, step) !== null;
  assert.ok(pastTheMark(hold) || refused || !step.charges, `drew the held-out case ${step.kind} @${hold}`);
  return { step, hold, label: `${step.kind} @${hold}` };
}

function rawGet(step: Step): string {
  const lines = [`GET ${step.url} HTTP/1.1`, `Host: ${LOOPBACK}`];
  for (const [name, value] of Object.entries(step.headers)) lines.push(`${name}: ${value}`);
  const cookies = Object.entries(step.cookies).map(([name, value]) => `${name}=${encodeURIComponent(value)}`);
  if (cookies.length > 0) lines.push(`Cookie: ${cookies.join('; ')}`);
  return `${lines.join('\r\n')}\r\n\r\n`;
}

/** Fails loudly rather than hang if an event never comes. Only a bound, never a wait for an answer. */
async function within<T>(promise: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const bound = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`no event within 10 s: ${what}`)), 10_000);
  });
  try {
    return await Promise.race([promise, bound]);
  } finally {
    clearTimeout(timer);
  }
}

/** Holds the request, destroys the socket under it, then lets the handler run to its answer. */
async function runAborted(
  port: number,
  gate: Gate,
  steer: SteerableParty,
  limits: Limits,
  ledgers: Map<string, Ledger>,
  world: World,
  plan: AbortPlan,
  context: string,
): Promise<Observed['refusedBy']> {
  const { step, hold } = plan;
  const ledger = ledgerFor(ledgers, step.address);
  const where = `${context} ${plan.label} ${step.kind} ${step.url.slice(0, 80)}`;
  steer.failStarts = step.failStart;
  const held = gate.arm(hold);
  const socket = net.connect(port, LOOPBACK);
  // A failed assertion or bound must not leave the handler parked at its hold, or `app.close()` waits forever.
  try {
    await within(
      new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('error', reject);
      }),
      `${where}: connect`,
    );
    socket.write(rawGet(step));
    const first = await within(
      Promise.race([held.arrived.then(() => 'held'), held.answered.then(() => 'answered')]),
      `${where}: never reached ${hold}`,
    );
    // An answer first means a budget the ledger thought open refused it.
    if (first !== 'held') socket.destroy();
    assert.equal(first, 'held', `${where}: answered before reaching ${hold}`);
    add(ledger.ceiling[step.route], limits.windowMs);
    assert.ok(
      ledger.ceiling[step.route].count <= limits.ceiling,
      `${where}: the ceiling is sized out of reach`,
    );
    const refusedBy = budgetRefusal(ledger, limits, step);
    socket.destroy();
    await within(held.aborted, `${where}: Fastify never ran onRequestAbort`);
    held.release();
    const status = await within(held.answered, `${where}: the handler never answered`);
    // Read from the product, so a budget skipped for an aborted request cannot pass on the ledger's word.
    if (refusedBy !== null) assert.equal(status, 429, `the ledger says ${refusedBy} refuses this: ${where}`);
    else assert.equal(status, step.admittedStatus, `the ledger admits this: ${where}`);
    if (refusedBy === null) advance(ledger, limits, world, step, null, pastTheMark(hold));
    return refusedBy;
  } finally {
    socket.destroy();
    held.release();
    gate.disarm();
  }
}

describe('P20 / invariant 29: an aborted sign-in request is charged only past its mark', () => {
  const SEEDS = 60;

  it('property-tested (60 seeds of 12-24 requests, about half aborted on a real socket, seeds 401-460): an abort before the mark charges nothing, hostile or genuine; an abort past the mark charges exactly one, even when the sign-in then completes', async () => {
    const reach = new Map<string, number>();
    const bump = (key: string) => reach.set(key, (reach.get(key) ?? 0) + 1);
    for (let seed = 401; seed < 401 + SEEDS; seed += 1) {
      const next = mulberry32(seed);
      const limits: Limits = { ceiling: 200, failures: 3 + intBelow(next, 4), windowMs: DEFAULT_WINDOW_MS };
      const { app, steer, gate } = await authApp(
        testConfig({
          RATE_LIMIT_OIDC_MAX: String(limits.ceiling),
          RATE_LIMIT_OIDC_FAILURE_MAX: String(limits.failures),
        }),
      );
      try {
        await app.listen({ port: 0, host: LOOPBACK });
        const address = app.server.address();
        assert.ok(address !== null && typeof address !== 'string', 'the abort leg needs a bound port');
        const ledgers = new Map<string, Ledger>();
        const ledger = ledgerFor(ledgers, LOOPBACK);
        const world: World = { outstanding: new Map(), consumed: new Map() };
        const length = 12 + intBelow(next, 13);
        for (let index = 0; index < length; index += 1) {
          const context = `seed ${seed} #${index}`;
          const roll = next();
          if (roll < 0.5) {
            // Mostly starts, so genuine cookies exist to abort.
            const kind: Kind =
              roll < 0.25
                ? 'start-ok'
                : roll < 0.32
                  ? 'callback-ok'
                  : roll < 0.4
                    ? pick(next, FAILING_KINDS)
                    : pick(next, HOSTILE_KINDS);
            await run(app, steer, limits, ledgers, world, drawStep(next, world, LOOPBACK, kind), context);
            continue;
          }
          const kind = pick(next, [
            'cookie-less',
            'wrong-state',
            'forged-cookie',
            'genuine-cookie',
            'genuine-cookie',
            'genuine-cookie',
            'start',
            'start',
          ] as const);
          const plan = drawAbort(next, world, ledger, limits, kind);
          const refusedBy = await runAborted(
            address.port,
            gate,
            steer,
            limits,
            ledgers,
            world,
            plan,
            context,
          );
          if (refusedBy !== null) bump('abort refused by an exhausted budget');
          else {
            bump(`abort ${plan.label}`);
            bump(pastTheMark(plan.hold) ? 'abort charged' : 'abort uncharged');
          }
        }

        const expected = failuresLeft(ledgers, limits, LOOPBACK);
        const result = await drain(app, steer, limits, ledgers, world, LOOPBACK, next, `seed ${seed}`);
        assert.equal(
          result.admitted,
          expected,
          `seed ${seed}: the failure budget had ${result.admitted} failures left after the aborts; ` +
            `the ledger, which charged only aborts past the mark, says ${expected}`,
        );
        assert.equal(
          result.refusedBy,
          'failures',
          `seed ${seed}: the drain was stopped by ${result.refusedBy}`,
        );
        bump('drained');
      } finally {
        await app.close();
      }
    }

    const floors: Record<string, number> = {
      'abort charged': 100,
      'abort uncharged': 200,
      'abort refused by an exhausted budget': 40,
      drained: SEEDS,
    };
    for (const label of [
      'no-cookie-callback @before-handler',
      'wrong-state-callback @before-handler',
      'forged-cookie-callback @before-handler',
      'callback-ok @before-handler',
      'callback-ok @consume',
      'callback-ok @exchange',
      'callback-refused @exchange',
      'callback-nonce-mismatch @exchange',
      'start-ok @before-handler',
      'start-ok @authorize',
      'start-unreachable @authorize',
    ]) {
      floors[`abort ${label}`] = 15;
    }
    for (const [key, floor] of Object.entries(floors)) {
      const count = reach.get(key) ?? 0;
      assert.ok(count >= floor, `reach "${key}" was ${count}, under its floor of ${floor}`);
    }
  });
});

type CookieFamily =
  | 'absent'
  | 'empty'
  | 'invented'
  | 'invented-dotted'
  | 'genuine'
  | 'tampered'
  | 'other-secret'
  | 'truncated'
  | 'swapped';

const COOKIE_FAMILIES: readonly CookieFamily[] = [
  'absent',
  'empty',
  'invented',
  'invented-dotted',
  'genuine',
  'tampered',
  'other-secret',
  'truncated',
  'swapped',
];

function sessionCookie(next: () => number, family: CookieFamily, tokens: readonly string[]): string | null {
  const token = pick(next, tokens);
  const genuine = hmacSign(token, SECRET);
  switch (family) {
    case 'absent':
      return null;
    case 'empty':
      return '';
    case 'invented':
      return cookieSafe(next, 8 + intBelow(next, 56));
    case 'invented-dotted':
      return `${cookieSafe(next, 43)}.${cookieSafe(next, 43)}`;
    case 'genuine':
      return genuine;
    case 'tampered': {
      const at = token.length + 1 + intBelow(next, genuine.length - token.length - 1);
      const swapped = genuine[at] === 'A' ? 'B' : 'A';
      return `${genuine.slice(0, at)}${swapped}${genuine.slice(at + 1)}`;
    }
    case 'other-secret':
      return hmacSign(token, OTHER_SECRET);
    case 'truncated':
      return genuine.slice(0, -1);
    case 'swapped': {
      const other = tokens.find((candidate) => candidate !== token) ?? `${token}x`;
      return `${other}${genuine.slice(token.length)}`;
    }
  }
}

type LimitedRoute = 'route-limit' | 'global' | 'expensive';

async function keyApp(limit: number): Promise<FastifyInstance> {
  const app = await buildApp({
    config: testConfig({ RATE_LIMIT_MAX: String(limit), RATE_LIMIT_EXPENSIVE_MAX: String(limit) }),
    database: stubDatabase,
  });
  app.get('/api/v1/test-route-limit', { config: { rateLimit: { max: limit, timeWindow: 60_000 } } }, () => ({
    ok: true,
  }));
  app.get('/api/v1/test-global', () => ({ ok: true }));
  // The decorator `POST /math/equity` spreads. No CSRF token, so an admitted request is a 403.
  app.post('/api/v1/test-expensive', { config: app.expensiveRateLimit }, () => ({ ok: true }));
  await app.ready();
  return app;
}

describe('P20 / invariant 29: the rate-limit key is a verified session, never the raw cookie bytes', () => {
  const SEEDS = 60;

  it('property-tested (60 seeds of 12-36 requests, seeds 201-260): an unverified cookie shares its address bucket', async () => {
    const reach = new Map<string, number>();
    const bump = (key: string) => reach.set(key, (reach.get(key) ?? 0) + 1);

    for (let seed = 201; seed < 201 + SEEDS; seed += 1) {
      const next = mulberry32(seed);
      const limit = 1 + intBelow(next, 4);
      const app = await keyApp(limit);
      try {
        assertSignerAgrees(app);
        const tokens = [cookieSafe(next, 43), cookieSafe(next, 43), cookieSafe(next, 43)];
        const counts = new Map<string, number>();
        const length = 12 + intBelow(next, 25);
        for (let index = 0; index < length; index += 1) {
          const route = pick(next, ['route-limit', 'global', 'expensive'] as const satisfies LimitedRoute[]);
          const family = pick(next, COOKIE_FAMILIES);
          const cookie = sessionCookie(next, family, tokens);
          const address = next() < 0.7 ? VICTIM : NEIGHBOUR;
          const token = cookie === null ? null : verifiedToken(cookie, SECRET);
          const bucket = token === null ? `address:${address}` : `session:${token}`;
          const counted = (counts.get(`${route}|${bucket}`) ?? 0) + 1;
          counts.set(`${route}|${bucket}`, counted);
          const addressExhausted = (counts.get(`${route}|address:${address}`) ?? 0) >= limit;

          const response = await app.inject({
            method: route === 'expensive' ? 'POST' : 'GET',
            url: `/api/v1/test-${route}`,
            remoteAddress: address,
            ...(cookie === null ? {} : { headers: { cookie: `${SESSION_COOKIE}=${cookie}` } }),
            ...(route === 'expensive' ? { payload: {} } : {}),
          });
          const expected = counted > limit ? 429 : route === 'expensive' ? 403 : 200;
          const where = `seed ${seed} #${index} ${route} ${family} ${address} -> ${response.statusCode}`;
          assert.equal(
            response.statusCode,
            expected,
            `${where}: the ${bucket.split(':')[0]} bucket holds ${counted}`,
          );
          assert.equal(
            response.headers['x-ratelimit-remaining'],
            String(Math.max(0, limit - counted)),
            where,
          );

          if (family === 'genuine') assert.ok(token !== null, `${where}: a genuine cookie failed the oracle`);
          if ((family === 'invented' || family === 'invented-dotted') && expected === 429)
            bump('invented refused');
          if (['tampered', 'other-secret', 'truncated', 'swapped'].includes(family) && expected === 429) {
            bump('bad signature refused');
          }
          if (token !== null && expected !== 429 && addressExhausted)
            bump('session admitted, address exhausted');
          bump(`family:${family}`);
        }
      } finally {
        await app.close();
      }
    }

    const floors: Record<string, number> = {
      'invented refused': 40,
      'bad signature refused': 40,
      'session admitted, address exhausted': 15,
    };
    for (const family of COOKIE_FAMILIES) floors[`family:${family}`] = 40;
    for (const [key, floor] of Object.entries(floors)) {
      const count = reach.get(key) ?? 0;
      assert.ok(count >= floor, `reach "${key}" was ${count}, under its floor of ${floor}`);
    }
  });

  it('example: sixty requests each inventing a new cookie, against a limit of three, are three admitted', async () => {
    const app = await keyApp(3);
    try {
      const next = mulberry32(7);
      const statuses: number[] = [];
      for (let index = 0; index < 60; index += 1) {
        const response = await app.inject({
          method: 'GET',
          url: '/api/v1/test-route-limit',
          headers: { cookie: `${SESSION_COOKIE}=${cookieSafe(next, 32)}` },
        });
        statuses.push(response.statusCode);
      }
      assert.equal(statuses.filter((status) => status === 200).length, 3, statuses.join(','));
      assert.equal(statuses.filter((status) => status === 429).length, 57, statuses.join(','));
    } finally {
      await app.close();
    }
  });
});

type BudgetOp =
  | { readonly op: 'charge' | 'credit' | 'query'; readonly key: string }
  | { readonly op: 'advance'; readonly by: number };

interface LoggedEvent {
  readonly at: number;
  readonly op: 'charge' | 'credit';
}

/**
 * The fixed-window rule as a player states it, recomputed from the whole log on every query: a window
 * opens at a charge made while none is open and lasts `windowMs`; within it the count is charges minus
 * credits, never below zero; outside every window the count is zero.
 */
function ruleCount(
  log: readonly LoggedEvent[],
  now: number,
  windowMs: number,
): { count: number; opened: number } {
  let opened = Number.NEGATIVE_INFINITY;
  let count = 0;
  for (const event of log) {
    const open = event.at - opened < windowMs;
    if (event.op === 'charge') {
      if (open) count += 1;
      else {
        opened = event.at;
        count = 1;
      }
    } else if (open) count = Math.max(0, count - 1);
  }
  return now - opened < windowMs ? { count, opened } : { count: 0, opened };
}

describe('P20 / invariant 29: OutcomeBudget counts outcomes per key over a fixed window', () => {
  const SEEDS = 300;

  it('property-tested (300 seeds of 60 operations, seeds 1001-1300, injected clock)', () => {
    const reach = new Map<string, number>();
    const bump = (key: string) => reach.set(key, (reach.get(key) ?? 0) + 1);

    for (let seed = 1001; seed < 1001 + SEEDS; seed += 1) {
      const next = mulberry32(seed);
      const max = 1 + intBelow(next, 4);
      const windowMs = pick(next, [5, 10, 60]);
      const keys = ['a', 'b', 'c', 'd', 'e'].slice(0, 1 + intBelow(next, 5));
      const bounded = next() < 0.3;
      const cache = bounded ? 1 + intBelow(next, keys.length) : 5_000;
      const evicting = cache < keys.length;
      const budget = new OutcomeBudget({ max, windowMs, cache });
      const logs = new Map<string, LoggedEvent[]>(keys.map((key) => [key, []]));
      const charges = new Map<string, number[]>(keys.map((key) => [key, []]));
      // Held keys, least recently charged or credited first. A key pushed out forgets its log.
      const held: string[] = [];
      const touch = (key: string) => {
        const at = held.indexOf(key);
        if (at !== -1) held.splice(at, 1);
        held.push(key);
        while (held.length > cache) {
          const evicted = held.shift();
          if (evicted !== undefined) logs.set(evicted, []);
          bump('eviction');
        }
      };
      let now = 1_000_000;

      for (let index = 0; index < 60; index += 1) {
        const roll = next();
        const key = pick(next, keys);
        const op: BudgetOp =
          roll < 0.4
            ? { op: 'charge', key }
            : roll < 0.55
              ? { op: 'credit', key }
              : roll < 0.8
                ? { op: 'query', key }
                : {
                    op: 'advance',
                    by: pick(next, [0, 1, windowMs - 1, windowMs, windowMs + 1, intBelow(next, 3)]),
                  };
        const where = `seed ${seed} #${index} max ${max} window ${windowMs} cache ${cache}`;
        if (op.op === 'advance') {
          now += op.by;
          continue;
        }
        const log = logs.get(op.key) ?? [];
        if (op.op === 'charge') {
          budget.charge(op.key, now);
          log.push({ at: now, op: 'charge' });
          charges.get(op.key)?.push(now);
          touch(op.key);
          continue;
        }
        if (op.op === 'credit') {
          const before = ruleCount(log, now, windowMs);
          if (before.count === 0) bump('credit with nothing to give back');
          budget.credit(op.key, now);
          // A credit outside an open window is a no-op, and a no-op does not count as use.
          if (held.includes(op.key) && now - before.opened < windowMs) {
            log.push({ at: now, op: 'credit' });
            touch(op.key);
          }
          continue;
        }
        const rule = ruleCount(log, now, windowMs);
        const ruleRefusal = rule.count >= max ? windowMs - (now - rule.opened) : null;
        const charged = budget.chargedFor(op.key, now);
        const refusal = budget.refusalFor(op.key, now);
        assert.equal(charged, rule.count, `${where}: chargedFor ${op.key}`);
        assert.equal(refusal, ruleRefusal, `${where}: refusalFor ${op.key}`);
        if (ruleRefusal !== null) bump(evicting ? 'refusal, exact, while evicting' : 'refusal, exact');
        if (rule.count > 0 && now - rule.opened === windowMs - 1) bump('last millisecond of a window');
        if (rule.count === 0 && log.length > 0 && now - rule.opened === windowMs)
          bump('window closed exactly');
        if (evicting && refusal !== null) {
          // Restated without the log, so a slip in the LRU model above cannot hide a bystander refusal.
          const recent = (charges.get(op.key) ?? []).filter((at) => now - at < windowMs).length;
          assert.ok(
            recent >= max,
            `${where}: ${op.key} refused with ${recent} recent charges against ${max}`,
          );
        }
      }
      assert.ok(budget.size() <= cache, `seed ${seed}: the map grew past its bound`);
      if (evicting) bump('evicting seed');
    }

    const floors: Record<string, number> = {
      'refusal, exact': 300,
      'last millisecond of a window': 40,
      'window closed exactly': 40,
      'credit with nothing to give back': 150,
      'refusal, exact, while evicting': 30,
      eviction: 300,
      'evicting seed': 30,
    };
    for (const [key, floor] of Object.entries(floors)) {
      const count = reach.get(key) ?? 0;
      assert.ok(count >= floor, `reach "${key}" was ${count}, under its floor of ${floor}`);
    }
  });
});

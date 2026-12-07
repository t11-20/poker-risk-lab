/**
 * Property P04: the Legends comparison prices a Scenario Lab spot against the opponent who made the bet.
 * The oracle is the same route given the spot by hand against a seat the test picks from the price, so a
 * scenario answer that matches no live bettor fails.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { content } from '@prl/content';
import type { Scenario } from '@prl/contracts';
import { createSecureRandom, parseCards } from '@prl/poker-engine';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.ts';
import { loadConfig } from '../../src/config.ts';
import { compareProfilesOnSpot } from '../../src/rooms/bots.ts';
import type { RoomStore } from '../../src/rooms/registry.ts';
import { RoomRegistry } from '../../src/rooms/registry.ts';
import { createManualClock } from '../../src/rooms/timers.ts';
import { createRoomRoutes } from '../../src/routes/rooms.ts';
import {
  ALLOWED_ORIGIN,
  mutableSessionStore,
  stubDatabase,
  TEST_SECRET,
} from './session-redaction-harness.ts';

const CSRF_ROUTE = '/api/v1/test-csrf-lab-opponent';
let app: FastifyInstance;

/** The comparison never reaches the room store, so any call to it is a failure of this harness. */
const untouchableStore = new Proxy({} as RoomStore, {
  get: (_target, name) => () => {
    throw new Error(`the comparison called the room store's ${String(name)}`);
  },
});

before(async () => {
  app = await buildApp({
    config: loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://unused:unused@127.0.0.1:5432/unused',
      PUBLIC_WEB_ORIGIN: ALLOWED_ORIGIN,
      SESSION_COOKIE_SECRET: TEST_SECRET,
      RATE_LIMIT_MAX: '5000',
      RATE_LIMIT_EXPENSIVE_MAX: '5000',
    }),
    database: stubDatabase,
  });
  app.get(CSRF_ROUTE, async (_request, reply) => ({ token: reply.generateCsrf() }));
  const registry = new RoomRegistry({
    store: untouchableStore,
    clock: createManualClock(),
    random: createSecureRandom(),
  });
  await app.register(createRoomRoutes({ registry, sessionStore: mutableSessionStore(new Map()) }), {
    prefix: '/api/v1',
  });
  await app.ready();
});

after(async () => {
  await app.close();
});

async function analysisFor(payload: Record<string, unknown>): Promise<string> {
  const csrf = await app.inject({ method: 'GET', url: CSRF_ROUTE });
  const cookie = csrf.cookies.find((entry) => entry.name === 'prl_csrf');
  assert.ok(cookie !== undefined);
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/legends/compare',
    payload: { profileIds: ['calling-station'], difficulty: 'educational', trials: 1, ...payload },
    cookies: { prl_csrf: cookie.value },
    headers: { 'x-csrf-token': String((csrf.json() as { token: string }).token), origin: ALLOWED_ORIGIN },
  });
  assert.equal(response.statusCode, 200, response.payload);
  return JSON.stringify((response.json() as { analysis: unknown }).analysis);
}

/**
 * Who a player says made the bet: a seat still in the hand that has out exactly what hero must match,
 * hero's own chips this street plus the price. Read from the price, not from a ranking of the seats.
 */
function bettors(scenario: Scenario) {
  const committed = scenario.committedThisStreet ?? {};
  const hero = scenario.seats.find((seat) => seat.isHero === true);
  const matched = (hero === undefined ? 0 : (committed[hero.seat] ?? 0)) + scenario.toCall;
  return scenario.seats.filter(
    (seat) => seat.isHero !== true && seat.folded !== true && (committed[seat.seat] ?? 0) === matched,
  );
}

describe('property P04: a Lab spot is priced against the live seat that made the bet', () => {
  it('every shipped scenario compares against a seat still in that has out what hero must match, as the same spot given by hand does (proved (exhaustive over every shipped scenario))', async () => {
    const reach = { scenarios: 0, withFoldedSeats: 0, foldedBeforeBettor: 0, heroIn: 0 };
    for (const scenario of content().scenarios) {
      const hero = scenario.seats.find((seat) => seat.isHero === true);
      assert.ok(hero !== undefined, scenario.id);
      const chips = Object.values(scenario.committedThisStreet ?? {}).reduce((sum, value) => sum + value, 0);
      const heroIn = scenario.committedThisStreet?.[hero.seat] ?? 0;
      // A request's situation cannot carry hero's chips in this street, so that spot is built in process;
      // this property is what holds the route, reached by scenario id, to it.
      const inProcess = (opponentStack: number): string =>
        JSON.stringify(
          compareProfilesOnSpot({
            spot: {
              heroCards: parseCards(hero.holeCards ?? ''),
              board: parseCards(scenario.board),
              street: scenario.street,
              pot: scenario.potBeforeStreet + chips,
              toCall: scenario.toCall,
              heroCommittedThisStreet: heroIn,
              heroStack: hero.stack,
              opponentStack,
              bigBlind: scenario.bigBlind,
            },
            profileIds: ['calling-station'],
            difficulty: 'educational',
            trials: 1,
            namingMode: 'archetype',
          }).analysis,
        );
      const byHand = async (opponentStack: number): Promise<string> =>
        heroIn > 0
          ? inProcess(opponentStack)
          : analysisFor({
              situation: {
                heroCards: hero.holeCards,
                board: scenario.board === '' ? undefined : scenario.board,
                street: scenario.street,
                pot: scenario.potBeforeStreet + chips,
                toCall: scenario.toCall,
                heroStack: hero.stack,
                opponentStack,
                bigBlind: scenario.bigBlind,
              },
            });
      const live = bettors(scenario);
      assert.ok(live.length > 0, `${scenario.id}: no seat still in has out what hero must match`);
      const expected = await Promise.all(live.map((seat) => byHand(seat.stack)));
      const actual = await analysisFor({ scenarioId: scenario.id });
      assert.ok(
        expected.includes(actual),
        `${scenario.id}: matches no spot priced by hand against a live bettor (${live.map((seat) => seat.label).join(', ')})`,
      );
      const firstOther = scenario.seats.find((seat) => seat.isHero !== true);
      reach.scenarios += 1;
      if (scenario.seats.some((seat) => seat.folded === true)) reach.withFoldedSeats += 1;
      if (firstOther?.folded === true) reach.foldedBeforeBettor += 1;
      if (heroIn > 0) reach.heroIn += 1;
    }
    assert.ok(reach.scenarios >= 30, `scenarios: ${reach.scenarios}, floor 30`);
    assert.ok(reach.withFoldedSeats >= 3, `with a folded seat: ${reach.withFoldedSeats}, floor 3`);
    assert.ok(reach.heroIn >= 5, `with hero's chips in this street: ${reach.heroIn}, floor 5`);
    assert.ok(
      reach.foldedBeforeBettor >= 1,
      `a folded seat listed before the bettor: ${reach.foldedBeforeBettor}, floor 1`,
    );
  });
});

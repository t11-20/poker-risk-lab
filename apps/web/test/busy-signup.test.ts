/**
 * When sign-up is busy, the table setup waits and tries again. It never tries by itself before the time
 * the server gave, never more than three times, and never sends two sign-ups for two quick presses.
 * The real hook runs on a fake clock, and what it returns is rendered by the real page component.
 */

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { describe, it, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { API_PATHS } from '@prl/contracts';
import { createElement, type ReactElement } from 'react';
import { ensureSession } from '../src/lib/guest-session.ts';
import type {
  LiveTable as LiveTableModel,
  useLiveTable as useLiveTableType,
} from '../src/lib/use-live-table.ts';
import { ClientHooks, importWithClientHooks, stubBrowserGlobal } from './client-hooks.ts';
import { importPage, json, markup } from './page-render.ts';

const { useLiveTable } = await importWithClientHooks<{ useLiveTable: typeof useLiveTableType }>(
  '../src/lib/use-live-table.ts',
);

const livePath = '../src/app/play/LiveTable.tsx';
const liveUrl = new URL(livePath, import.meta.url).href;
const modelUrl = `data:text/javascript,${encodeURIComponent(`
  let model;
  export function seedModel(value) { model = value; }
  export function useLiveTable() { return model; }
  // busy-signup.test
`)}`;
const { seedModel } = (await import(modelUrl)) as { seedModel(model: LiveTableModel): void };
const modelHook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@/lib/use-live-table.ts' && context.parentURL === liveUrl) {
      return { url: modelUrl, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
const { LiveTable } = await importPage<{ LiveTable: () => ReactElement }>(livePath).finally(() =>
  modelHook.deregister(),
);

const USER = { id: 'usr_reader', displayName: 'Guest', kind: 'guest', units: 1_000 };
const ROOM = { id: 'room_new', name: 'Bot table', ownerUserId: USER.id, maxSeats: 6, members: [] };
const ANONYMOUS = { user: null, csrfToken: 'anonymous' };
const CODE = 'ABCD-EFGH-JKMN-PQRS';
const TOO_QUICKLY = 'You are doing that too quickly. Give it a moment.';

const busy = (retryAfterSeconds?: number): Response =>
  json(429, {
    error: {
      code: 'rate_limited',
      message: TOO_QUICKLY,
      requestId: 'r',
      ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
    },
  });

/** One open `/play` page. `signups` answers each sign-up in turn, and a sign-up past the end succeeds. */
async function openPage(t: TestContext, signups: readonly (() => Response | Promise<Response>)[]) {
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  stubBrowserGlobal(t, 'window', {
    sessionStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
  });

  const calls: string[] = [];
  let signedIn = false;
  const signUp = async (): Promise<Response> => {
    const sent = calls.filter((call) => call === 'sign-up').length;
    const answer = await (signups[sent - 1]?.() ?? json(200, { user: USER, csrfToken: 'guest' }));
    signedIn ||= answer.ok;
    return answer;
  };
  t.mock.method(globalThis, 'fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    init?.signal?.throwIfAborted();
    const url = String(input);
    const post = init?.method === 'POST';
    if (url.endsWith(API_PATHS.guest())) {
      calls.push('sign-up');
      return signUp();
    }
    if (url.endsWith(API_PATHS.session())) {
      return json(200, { user: signedIn ? USER : null, csrfToken: signedIn ? 'guest' : 'anonymous' });
    }
    if (url.endsWith(API_PATHS.roomJoin())) {
      calls.push('join');
      return json(200, { room: ROOM });
    }
    assert.ok(url.endsWith(API_PATHS.rooms()), url);
    if (post) calls.push('create');
    return json(200, post ? { room: ROOM, inviteCode: CODE } : { rooms: [] });
  });

  const timers = new Set<{ readonly at: number; readonly run: () => void }>();
  const scheduler = {
    now: () => Date.now(),
    delay: (ms: number, run: () => void) => {
      const timer = { at: Date.now() + ms, run };
      timers.add(timer);
      return () => void timers.delete(timer);
    },
  };
  const socketFactory = () => ({ send: () => undefined, close: () => undefined });
  const hooks = new ClientHooks();
  t.after(() => hooks.unmount());

  const draw = (): LiveTableModel => {
    const live = hooks.render(() => useLiveTable({ url: 'ws://example.test', scheduler, socketFactory }));
    hooks.commit();
    return live;
  };
  /** Lets the requests on their way answer, then renders what they changed. */
  const settle = async (): Promise<LiveTableModel> => {
    for (let turn = 0; turn < 12; turn += 1) await setImmediate();
    return draw();
  };
  draw();
  await settle();

  return {
    calls,
    draw,
    settle,
    timers,
    signups: () => calls.filter((call) => call === 'sign-up').length,
    press: (action: (live: LiveTableModel) => void) => {
      action(draw());
      return settle();
    },
    pass: (ms: number) => {
      t.mock.timers.setTime(Date.now() + ms);
      for (const timer of [...timers]) {
        if (timer.at > Date.now()) continue;
        timers.delete(timer);
        timer.run();
      }
      return settle();
    },
    leave: () => hooks.unmount(),
    html: () => {
      seedModel(draw());
      return markup(createElement(LiveTable));
    },
  };
}

/** Answered at the end whatever happens, because an unanswered sign-up is shared with the next test. */
function heldAnswer(t: TestContext): PromiseWithResolvers<Response> {
  const held = Promise.withResolvers<Response>();
  t.after(async () => {
    held.resolve(busy());
    await setImmediate();
  });
  return held;
}

type Page = Awaited<ReturnType<typeof openPage>>;

const statusLine = (page: Page): string =>
  /<p aria-label="Where the table has got to"[^>]*>([^<]*)<\/p>/u.exec(page.html())?.[1] ?? 'no status line';
const hintLine = (page: Page): string =>
  /<p class="prl-note prl-play__connection-hint"[^>]*>([^<]*)<\/p>/u.exec(page.html())?.[1] ?? 'no hint line';
const button = (page: Page, name: string): string | undefined =>
  [...page.html().matchAll(/<button[^>]*>([^<]*)<\/button>/gu)].find(([, text]) => text === name)?.[0];
const tryNow = (live: LiveTableModel): void => {
  assert.ok(live.busySignup?.state === 'waiting', 'no wait is running');
  live.busySignup.tryNow();
};

const WAITING = 'A lot of people are joining right now. We will try again in 20 seconds.';

describe('a busy sign-up at the table', () => {
  it('waits for the time the server gave, then tries again by itself and opens the table', async (t) => {
    const page = await openPage(t, [() => busy(20)]);
    await page.press((live) => live.start());
    assert.equal(statusLine(page), WAITING);
    assert.doesNotMatch(page.html(), /too quickly|could not be prepared|Loading the table/u);

    await page.pass(19_999);
    assert.equal(page.signups(), 1, 'tried again before the time the server gave');
    const live = await page.pass(1);
    assert.equal(page.signups(), 2);
    assert.equal(live.phase, 'ready');
    assert.equal(live.busySignup, null);
    assert.deepEqual(page.calls, ['sign-up', 'sign-up', 'create']);
  });

  it('tries again at most three times, then says what to press', async (t) => {
    const page = await openPage(
      t,
      Array.from({ length: 9 }, () => () => busy(20)),
    );
    await page.press((live) => live.start());
    for (const sent of [2, 3, 4]) {
      await page.pass(20_000);
      assert.equal(page.signups(), sent);
    }
    assert.equal(statusLine(page), 'Still busy. Wait a minute, then press “Deal me in” again.');
    assert.ok(button(page, 'Deal me in'), 'the button the sentence names is not on the page');
    assert.equal(button(page, 'Try now'), undefined);
    assert.doesNotMatch(page.html(), /too quickly|could not be prepared|role="alert"/u);
    await page.pass(3_600_000);
    assert.equal(page.signups(), 4, 'it kept trying after it said it had stopped');

    await page.press((live) => live.start());
    assert.equal(page.signups(), 5, 'a new press starts again');
    assert.equal(statusLine(page), WAITING);
  });

  it('does not guess a wait when the server gives no time', async (t) => {
    const page = await openPage(t, [() => busy()]);
    const live = await page.press((current) => current.start());
    assert.equal(live.busySignup?.state, 'stillBusy');
    assert.equal(page.timers.size, 0);
    await page.pass(3_600_000);
    assert.equal(page.signups(), 1);
  });

  it('says the wait once, and counts down outside every live region', async (t) => {
    const page = await openPage(t, [() => busy(20)]);
    await page.press((live) => live.start());
    assert.equal(hintLine(page), '20 seconds left.');
    await page.pass(6_000);
    assert.equal(hintLine(page), '14 seconds left.');
    assert.equal(statusLine(page), WAITING, 'a status line that ticks is read out every second');
    await page.pass(13_500);
    assert.equal(hintLine(page), '1 second left.');
  });

  it('leaves any other refusal as it was', async (t) => {
    const page = await openPage(t, [
      () => json(500, { error: { code: 'internal_error', message: 'Something broke.', requestId: 'r' } }),
    ]);
    const live = await page.press((current) => current.start());
    assert.equal(live.phase, 'failed');
    assert.equal(live.setupError, 'Something broke.');
    assert.equal(page.timers.size, 0);
  });
});

describe('Try now', () => {
  it('sends one sign-up for two quick presses, and the old wait sends no other', async (t) => {
    const held = heldAnswer(t);
    const page = await openPage(t, [() => busy(20), () => held.promise]);
    const waiting = await page.press((live) => live.start());
    assert.ok(button(page, 'Try now'));

    await page.press((live) => {
      tryNow(live);
      tryNow(live);
    });
    assert.equal(page.signups(), 2);
    // The same button, still able to hold the focus, while its try is on the way.
    const trying = button(page, 'Try now');
    assert.match(trying ?? 'gone', /aria-disabled="true"/u);
    assert.doesNotMatch(trying ?? '', / disabled/u);
    tryNow(waiting);
    await page.pass(20_000);
    assert.equal(page.signups(), 2, 'a late press or the old timer sent another');

    held.resolve(busy(20));
    await page.settle();
    assert.equal(statusLine(page), WAITING);
    assert.doesNotMatch(button(page, 'Try now') ?? 'gone', /disabled/u);
  });

  it('spends one of the three tries', async (t) => {
    const page = await openPage(
      t,
      Array.from({ length: 9 }, () => () => busy(20)),
    );
    await page.press((live) => live.start());
    for (let press = 0; press < 3; press += 1) await page.press(tryNow);
    assert.equal(page.signups(), 4);
    assert.equal(page.draw().busySignup?.state, 'stillBusy');
  });
});

describe('what ends the wait', () => {
  it('stops when the reader leaves the page', async (t) => {
    const page = await openPage(t, [() => busy(20)]);
    await page.press((live) => live.start());
    assert.equal(page.timers.size, 1);
    page.leave();
    assert.equal(page.timers.size, 0);
    await page.pass(60_000);
    assert.equal(page.signups(), 1);
  });

  it('stops when the reader joins a private table instead', async (t) => {
    const page = await openPage(t, [() => busy(20)]);
    await page.press((live) => live.start());
    const live = await page.press((current) => current.joinByInviteCode(CODE));
    assert.equal(live.phase, 'ready');
    assert.equal(page.timers.size, 0);
    await page.pass(60_000);
    assert.deepEqual(page.calls, ['sign-up', 'sign-up', 'join'], 'the first press still opened a table');
  });

  it('names the button that was pressed when joining or starting a private table', async (t) => {
    const page = await openPage(
      t,
      Array.from({ length: 9 }, () => () => busy()),
    );
    const live = await page.press((current) => current.joinByInviteCode(CODE));
    assert.equal(statusLine(page), 'Still busy. Wait a minute, then press “Join that table” again.');
    assert.equal(live.join.state, 'idle', 'the same sentence would show twice');
    await page.press((current) => current.startPrivateTable());
    assert.equal(statusLine(page), 'Still busy. Wait a minute, then press “Start a private table” again.');
    for (const name of ['Join that table', 'Start a private table']) assert.ok(button(page, name), name);
  });
});

describe('two presses while the first sign-up is on its way', () => {
  it('uses its answer, not a session read that began before the guest existed', async (t) => {
    const sent: string[] = [];
    const late = heldAnswer(t);
    const signUp = heldAnswer(t);
    t.mock.method(globalThis, 'fetch', (input: RequestInfo | URL) => {
      const path = String(input).endsWith(API_PATHS.guest()) ? 'sign-up' : 'read';
      sent.push(path);
      if (path === 'sign-up') return signUp.promise;
      return sent.length === 1 ? Promise.resolve(json(200, ANONYMOUS)) : late.promise;
    });
    const first = ensureSession();
    for (let turn = 0; turn < 12; turn += 1) await setImmediate();
    assert.deepEqual(sent, ['read', 'sign-up']);
    const second = ensureSession();
    signUp.resolve(json(200, { user: USER, csrfToken: 'guest' }));
    await first;
    late.resolve(json(200, ANONYMOUS));
    assert.equal((await second).user.id, USER.id);
    assert.deepEqual(sent, ['read', 'sign-up']);
  });

  it('sends one sign-up, whichever button the second press is on', async (t) => {
    const held = heldAnswer(t);
    const page = await openPage(t, [() => held.promise]);
    await page.press((live) => {
      live.start();
      live.start();
    });
    assert.equal(page.signups(), 1);
    await page.press((live) => live.joinByInviteCode(CODE));
    held.resolve(json(200, { user: USER, csrfToken: 'guest' }));
    const live = await page.settle();
    assert.deepEqual(page.calls, ['sign-up', 'join']);
    assert.equal(live.phase, 'ready');
  });
});

/**
 * A reader who arrived by client navigation has no session, so the first quiz answer, lesson read or
 * Lab choice mints a guest before it writes. Two quick presses must make one guest, and a failed mint
 * must still let the server grade the answer anonymously.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src');

// Defined before the import, because `API_ORIGIN` resolves at evaluation.
Object.defineProperty(globalThis, 'window', {
  value: { location: { origin: 'http://localhost' } },
  configurable: true,
  writable: true,
});

const { subscribeToAcceptedMutations } = await import('../src/lib/api.ts');
const { ensureSession, writeToken } = await import('../src/lib/guest-session.ts');
const { submitQuizAttempt } = await import('../src/lib/quiz-attempts.ts');
const { submitLessonRead } = await import('../src/lib/lesson-reads.ts');

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const USER = { id: 'usr_1', displayName: 'Guest', kind: 'guest', units: 1000 };
const ANONYMOUS = { user: null, csrfToken: 'anon-token', protocolVersion: 1, oidcEnabled: false };
const SIGNED_IN = { user: USER, csrfToken: 'guest-token', protocolVersion: 1, oidcEnabled: false };

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly token: string | null;
}

/** A fake API whose session starts anonymous and becomes the guest once `POST /auth/guest` lands. */
async function withApi<T>(
  options: {
    readonly guestStatus?: number;
    readonly guestDelayMs?: number;
    readonly firstReadDelayMs?: number;
  },
  run: (seen: Seen[]) => Promise<T>,
): Promise<T> {
  const seen: Seen[] = [];
  let minted = false;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    seen.push({ method, path, token: headers.get('x-csrf-token') });
    if (path.endsWith('/auth/session')) {
      const answer = json(minted ? SIGNED_IN : ANONYMOUS);
      if (seen.length === 1) await new Promise((settle) => setTimeout(settle, options.firstReadDelayMs ?? 0));
      return answer;
    }
    if (path.endsWith('/auth/guest')) {
      await new Promise((settle) => setTimeout(settle, options.guestDelayMs ?? 0));
      const status = options.guestStatus ?? 200;
      if (status !== 200) {
        return json(
          { error: { code: 'rate_limited', message: 'Too many requests.', requestId: 'r' } },
          status,
        );
      }
      minted = true;
      return json(SIGNED_IN);
    }
    if (path.includes('/quiz')) return json({ correct: true, explanation: 'Why.', recorded: minted });
    if (path.includes('/lessons/')) return json({ completedAt: minted ? '2026-12-23T10:00:00Z' : null });
    return json({ error: { code: 'not_found', message: 'none', requestId: 'r' } }, 404);
  }) as typeof globalThis.fetch;
  try {
    return await run(seen);
  } finally {
    globalThis.fetch = original;
  }
}

const mints = (seen: readonly Seen[]): number =>
  seen.filter((call) => call.method === 'POST' && call.path.endsWith('/auth/guest')).length;

describe('a write with no session mints a guest first', () => {
  it('records a quiz answer and a lesson read under the new guest', async () => {
    await withApi({}, async (seen) => {
      const verdict = await submitQuizAttempt('quiz-1' as never, {
        questionId: 'q1' as never,
        answer: { kind: 'choice', index: 0 },
      });
      assert.equal(verdict.state, 'live');
      const read = await submitLessonRead('lesson-1' as never);
      assert.equal(read.state, 'recorded');
      assert.equal(mints(seen), 1);
      const writes = seen.filter((call) => call.method === 'POST' && !call.path.endsWith('/auth/guest'));
      assert.ok(writes.length === 2);
      for (const write of writes) assert.equal(write.token, 'guest-token');
    });
  });

  it('tells the header to re-read the session once the guest exists', async () => {
    await withApi({}, async () => {
      let fired = 0;
      const unsubscribe = subscribeToAcceptedMutations(() => {
        fired += 1;
      });
      try {
        await writeToken();
      } finally {
        unsubscribe();
      }
      assert.equal(fired, 1, 'The header shows units only after a re-read, so the mint must signal it.');
    });
  });

  it('mints one guest for two quick answers', async () => {
    await withApi({ guestDelayMs: 20 }, async (seen) => {
      const tokens = await Promise.all([writeToken(), writeToken(), writeToken()]);
      assert.deepEqual(tokens, ['guest-token', 'guest-token', 'guest-token']);
      assert.equal(mints(seen), 1, 'Three presses during one mint must share it.');
    });
  });

  it('makes one guest when the table signs up while a quiz answer is still reading the session', async () => {
    await withApi({ firstReadDelayMs: 40 }, async (seen) => {
      const answer = writeToken();
      const table = await ensureSession();
      assert.equal(table.csrfToken, 'guest-token');
      assert.equal(await answer, 'guest-token');
      assert.equal(mints(seen), 1, 'the slow read said nobody was signed in, and that was out of date');
    });
  });

  it('grades anonymously and says nothing was kept when the mint is refused', async () => {
    await withApi({ guestStatus: 429 }, async (seen) => {
      const verdict = await submitQuizAttempt('quiz-1' as never, {
        questionId: 'q1' as never,
        answer: { kind: 'choice', index: 0 },
      });
      assert.equal(verdict.state, 'anonymous');
      const quiz = seen.find((call) => call.path.includes('/quiz'));
      assert.equal(quiz?.token, 'anon-token');
      const read = await submitLessonRead('lesson-1' as never);
      assert.equal(read.state, 'anonymous');
      // A refused mint is not remembered, so the next press tries again.
      assert.equal(mints(seen), 2);
    });
  });
});

describe('every learner write goes through the minting path', () => {
  it('has no write that reads the session token on its own', () => {
    for (const file of [
      ['lib', 'quiz-attempts.ts'],
      ['lib', 'lesson-reads.ts'],
      ['components', 'ScenarioStage.tsx'],
    ]) {
      const source = readFileSync(join(SRC, ...file), 'utf8');
      assert.match(source, /writeToken\(/u, `${file.join('/')} must mint through writeToken`);
      assert.doesNotMatch(source, /fetchSession\(/u, `${file.join('/')} reads a token that cannot write`);
    }
  });
});

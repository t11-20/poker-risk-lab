/**
 * Finds, launches and waits for the Chrome every browser gate drives over DevTools.
 *
 * The startup budget is 30s because the old 9s budget (60 polls 150ms apart) failed both PASS 3 tests
 * in check-contrast.test.mjs on a busy CI runner. The wait ends early, with the exit code, when Chrome
 * exits first, so a crash is not reported as a timeout.
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { NOTICE_CLOSED_KEY } from '../apps/web/src/lib/entry-notice.ts';
import { refuseOccupiedPort } from './gate-servers.mjs';

export const ENTRY_NOTICE_SELECTOR = '.prl-entry-notice[role="dialog"]';
/** Seeded by each gate's own negative control, which must then see the notice open. */
export const WRONG_NOTICE_KEY = `${NOTICE_CLOSED_KEY}.wrong`;

/** Every later document in the tab, so a sweep measures the page and not the entry notice over it. */
export async function seedEntryNotice(page, key = NOTICE_CLOSED_KEY) {
  const { identifier } = await page.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { sessionStorage.setItem(${JSON.stringify(key)}, '1'); } catch {}`,
  });
  return identifier;
}

/**
 * Read after hydration plus two tasks, because the notice opens in an effect and an unhydrated page
 * shows no notice whatever is stored.
 */
const NOTICE_STATE = `(async () => {
  const hydrated = () => Object.keys(document.getElementById('prl-main') ?? {}).some((key) =>
    key.startsWith('__reactFiber$'));
  for (let i = 0; i < 200 && !hydrated(); i += 1) await new Promise((r) => setTimeout(r, 50));
  for (let i = 0; i < 2; i += 1) await new Promise((r) => setTimeout(r, 50));
  let closed = null;
  try { closed = sessionStorage.getItem(${JSON.stringify(NOTICE_CLOSED_KEY)}); } catch {}
  return {
    hydrated: hydrated(),
    open: document.querySelector(${JSON.stringify(ENTRY_NOTICE_SELECTOR)}) !== null,
    closed,
  };
})()`;

export function readEntryNotice(page) {
  return page.evaluate(NOTICE_STATE);
}

const ABSENCE_REFUSED = 'the entry notice must be seeded closed';
const NOTICE_OPEN_REFUSAL = 'the notice is open';
const MARKER_REFUSAL = 'the marker is missing';
const HYDRATION_REFUSAL = 'the page is not hydrated';

export async function assertEntryNoticeAbsent(page, url) {
  const state = await readEntryNotice(page);
  const detail = `(hydrated ${state.hydrated}, open ${state.open}, ${NOTICE_CLOSED_KEY}=${state.closed})`;
  if (!state.hydrated) {
    throw new Error(`${url}: ${ABSENCE_REFUSED} because ${HYDRATION_REFUSAL} ${detail}`);
  }
  if (state.open) {
    throw new Error(`${url}: ${ABSENCE_REFUSED} because ${NOTICE_OPEN_REFUSAL} ${detail}`);
  }
  if (state.closed !== '1') {
    throw new Error(`${url}: ${ABSENCE_REFUSED} because ${MARKER_REFUSAL} ${detail}`);
  }
}

export async function waitForEntryNotice(page) {
  const state = await readEntryNotice(page);
  if (!state.hydrated || !state.open) {
    throw new Error(`the unseeded page did not open the entry notice (hydrated ${state.hydrated})`);
  }
}

/**
 * Seeds the wrong key and returns the absence error only when the guard refuses because the notice
 * is open. A missing marker is also true of a page that never rendered one.
 */
export async function wrongSeedControl(page, url) {
  const identifier = await seedEntryNotice(page, WRONG_NOTICE_KEY);
  try {
    await page.goto(url);
    try {
      await assertEntryNoticeAbsent(page, url);
      return null;
    } catch (error) {
      if (error instanceof Error && error.message.includes(NOTICE_OPEN_REFUSAL)) return error.message;
      if (error instanceof Error && error.message.includes(ABSENCE_REFUSED)) return null;
      throw error;
    }
  } finally {
    await page.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  }
}

export const DEVTOOLS_STARTUP_TIMEOUT_MS = 30_000;
/**
 * No DevTools call a gate makes takes minutes. Without a bound, a headless Chrome that stopped answering
 * on 2026-11-22 held `test:age-gate`, and `verify` behind it, for three hours.
 */
export const CDP_CALL_TIMEOUT_MS = 300_000;
const POLL_MS = 150;
const POLL_TIMEOUT_MS = 1_000;

const INSTALLED_CHROMES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

export function chromePath(env = process.env, exists = existsSync) {
  const candidates = [env.CHROME_PATH, ...INSTALLED_CHROMES].filter(
    (path) => typeof path === 'string' && path !== '',
  );
  const found = candidates.find((path) => exists(path));
  if (found === undefined) {
    throw new Error(
      `no Chrome found. Set CHROME_PATH, or install one of:\n${candidates.map((p) => `  ${p}`).join('\n')}`,
    );
  }
  return found;
}

export async function waitForDevtools(child, port, timeoutMs = DEVTOOLS_STARTUP_TIMEOUT_MS) {
  let exited = null;
  const onExit = (code, signal) => {
    exited = { code, signal };
  };
  child.once('exit', onExit);
  try {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (exited !== null || child.exitCode !== null) {
        const how = exited ?? { code: child.exitCode, signal: child.signalCode };
        throw new Error(
          `Chrome exited (code ${String(how.code)}, signal ${String(how.signal)}) before it opened a ` +
            `debugging port on ${port}`,
        );
      }
      // Each poll is capped at a second and at the remaining budget, so a listener that never answers
      // cannot hold `fetch` open past the deadline.
      const signal = AbortSignal.timeout(Math.max(1, Math.min(POLL_TIMEOUT_MS, deadline - Date.now())));
      const version = await fetch(`http://127.0.0.1:${port}/json/version`, { signal })
        .then((response) => response.json())
        .catch(() => null);
      if (version !== null) return version;
      await delay(POLL_MS);
    }
    throw new Error(`Chrome did not open a debugging port on ${port} within ${timeoutMs / 1000}s`);
  } finally {
    child.off('exit', onExit);
  }
}

/**
 * For port 0, which Chrome answers by picking a free port and writing it to `DevToolsActivePort` in the
 * profile, so a gate drives only the Chrome it launched. The port must serve the browser the file names.
 */
export async function waitForDevtoolsFile(child, profile, timeoutMs = DEVTOOLS_STARTUP_TIMEOUT_MS) {
  const file = join(profile, 'DevToolsActivePort');
  let exited = null;
  const onExit = (code, signal) => {
    exited = { code, signal };
  };
  child.once('exit', onExit);
  try {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (exited !== null || child.exitCode !== null) {
        const how = exited ?? { code: child.exitCode, signal: child.signalCode };
        throw new Error(
          `Chrome exited (code ${String(how.code)}, signal ${String(how.signal)}) before it wrote ${file}`,
        );
      }
      const [port, path] = readDevtoolsFile(file);
      if (port !== undefined) {
        const signal = AbortSignal.timeout(Math.max(1, Math.min(POLL_TIMEOUT_MS, deadline - Date.now())));
        const version = await fetch(`http://127.0.0.1:${port}/json/version`, { signal })
          .then((response) => response.json())
          .catch(() => null);
        if (version !== null) {
          if (version.webSocketDebuggerUrl !== `ws://127.0.0.1:${port}${path}`) {
            throw new Error(
              `port ${port} answered as ${String(version.webSocketDebuggerUrl)}, not as the Chrome that ` +
                `wrote ${path} to ${file}`,
            );
          }
          return { port: Number(port), version };
        }
      }
      await delay(POLL_MS);
    }
    throw new Error(`Chrome did not write a debugging port to ${file} within ${timeoutMs / 1000}s`);
  } finally {
    child.off('exit', onExit);
  }
}

/** A missing file, or one without both lines yet, reads as not written yet. */
function readDevtoolsFile(file) {
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const [port, path] = text.split('\n');
  if (!/^\d+$/u.test(port ?? '') || !(path ?? '').startsWith('/devtools/browser/')) return [];
  return [port, path];
}

/**
 * Without a fixed `profile` each run gets a fresh one, removed after, so no seeded cookie carries over.
 * A non-zero `port` is refused when something already answers on it, since Chrome writes no
 * `DevToolsActivePort` for one and the poll could not tell a stranger from its own child.
 */
export async function withChrome({ headful, port, profile, freshProfile, flags, dim }, run) {
  const binary = chromePath();
  if (port !== 0) {
    await refuseOccupiedPort(
      `http://127.0.0.1:${port}`,
      'A Chrome launched there could not be told from it. Stop it, or pick another port.',
    );
  }
  const userDataDir = profile ?? mkdtempSync(join(tmpdir(), freshProfile));
  // A fixed profile keeps the last run's file, which names a port that Chrome may no longer hold.
  if (profile !== undefined) rmSync(join(profile, 'DevToolsActivePort'), { force: true });
  const child = spawn(
    binary,
    [
      headful ? '--no-first-run' : '--headless=new',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-timer-throttling',
      ...flags,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  try {
    const opened =
      port === 0
        ? await waitForDevtoolsFile(child, userDataDir)
        : { port, version: await waitForDevtools(child, port) };
    const openTab = async () => {
      const target = await fetch(`http://127.0.0.1:${opened.port}/json/new?about:blank`, {
        method: 'PUT',
      }).then((r) => r.json());
      return target.webSocketDebuggerUrl;
    };
    return await run({ version: opened.version, openTab });
  } finally {
    child.kill('SIGTERM');
    if (profile === undefined) {
      // Chrome writes its profile as it exits, so removal retries and tolerates failure.
      try {
        rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      } catch (error) {
        console.log(
          dim(
            `  left the browser profile at ${userDataDir} (${error instanceof Error ? error.message : error})`,
          ),
        );
      }
    }
  }
}

/**
 * The DevTools calls one page is waiting on. Once a call goes unanswered for the bound, or the socket
 * closes, every waiting and later call rejects at once, because the gates retry failed calls and a
 * per-call bound alone multiplied into hours on a frozen Chrome.
 */
export class DevtoolsReplies {
  #pending = new Map();
  #broken = null;
  #timeoutMs;

  constructor(timeoutMs = CDP_CALL_TIMEOUT_MS) {
    this.#timeoutMs = timeoutMs;
  }

  expect(id, method) {
    if (this.#broken !== null) return Promise.reject(this.#broken);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => this.fail(new Error(`Chrome did not answer ${method} within ${this.#timeoutMs / 1000}s`)),
        this.#timeoutMs,
      );
      this.#pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
    });
  }

  /** A reply to a call that already failed is dropped; ids are never reused. */
  settle(message) {
    const waiter = this.#pending.get(message.id);
    if (waiter === undefined) return;
    this.#pending.delete(message.id);
    if (message.error !== undefined) waiter.reject(new Error(JSON.stringify(message.error)));
    else waiter.resolve(message.result);
  }

  fail(error) {
    this.#broken ??= error;
    const waiting = [...this.#pending.values()];
    this.#pending.clear();
    for (const waiter of waiting) waiter.reject(this.#broken);
  }
}

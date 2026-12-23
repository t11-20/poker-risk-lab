#!/usr/bin/env node
/**
 * Real keyboard navigation in real Chrome over the DevTools Protocol, with Node built-ins only
 * (`pnpm run test:keyboard`). Keys go through `Input.dispatchKeyEvent`, because a synthesised
 * `KeyboardEvent` does not move focus. Per route it checks reachability, document order, a visible
 * focus indicator, no trap and the skip link, then plays a hand at a live table by keyboard.
 *
 * `--start` uses web port 3464. The API must stay on 3001, because `apps/web/next.config.ts` freezes the
 * `/api/*` rewrite destination into `.next/routes-manifest.json` at build time, and a build without
 * `PRL_API_REWRITE_ORIGIN` points at `http://localhost:3001`.
 *
 * Under `--start` a second web app with no API behind it serves /review's sample rows on 3469, the only
 * populated hand list a gate can reach. Without `--start` it is measured only when `--offline-web` names one.
 *
 * Use `--journey replay-timeline`, `learn-recording`, `wrapped-select`, `entry-notice` or `turn-in-view`
 * to run one journey.
 * With `--cdp-port`, the audit opens and closes a tab in a local Chrome already listening on that port.
 */

import { writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { NOTICE_CLOSED_KEY } from '../apps/web/src/lib/entry-notice.ts';
// Imported so a reworded receipt cannot leave the journey waiting for copy the page no longer renders.
import { LESSON_READ_CONFIRMATION } from '../apps/web/src/lib/lesson-reads.ts';
import { API_PATHS } from '../packages/contracts/src/api-paths.ts';
import {
  assertEntryNoticeAbsent,
  DevtoolsReplies,
  readEntryNotice,
  seedEntryNotice,
  waitForEntryNotice,
  withChrome,
  wrongSeedControl,
} from './chrome-devtools.mjs';
import { ManagedServer, refuseOccupiedPort } from './gate-servers.mjs';
import { settledPaintSource } from './page-settle.mjs';
import {
  REMOVE_WORTH_ROW,
  REVIEW_EMPTY,
  REVIEW_SAMPLE_ROWS,
  WORTH_ROUTE,
  WORTH_STATE,
  worthRowProblem,
} from './review-states.mjs';
import { DEAL_CONTROL, MANUAL_CONTROLS, tableControlExpression } from './table-controls.mjs';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? (args[index + 1] ?? fallback) : fallback;
};
const WEB_ORIGIN = flag('--web', process.env['PRL_WEB_ORIGIN'] ?? 'http://localhost:3000');
const HEADFUL = args.includes('--headful');
const JSON_OUT = flag('--json', null);
const START = args.includes('--start');
const WITH_API = args.includes('--with-api');
const API_ORIGIN = flag('--api', process.env['PRL_API_ORIGIN'] ?? 'http://127.0.0.1:3001');
const OFFLINE_WEB_GIVEN =
  args.includes('--offline-web') || process.env['PRL_WEB_OFFLINE_ORIGIN'] !== undefined;
const OFFLINE_WEB_ORIGIN = flag(
  '--offline-web',
  process.env['PRL_WEB_OFFLINE_ORIGIN'] ?? 'http://127.0.0.1:3469',
);
// Port 1 needs root to bind, so nothing can answer there.
const DEAD_API_ORIGIN = 'http://127.0.0.1:1';
const READY_TIMEOUT_SECONDS = Number(flag('--ready-timeout', '120'));
// Narrowing is for rechecking routes. The cross-route journeys run only with the full list.
const ROUTE_LIST = args.includes('--routes') ? flag('--routes', '') : null;
const JOURNEY = args.includes('--journey') ? flag('--journey', '') : null;
const CDP_PORT = flag('--cdp-port', null);
export const ROUTE_VIEWPORT = { width: 1440, height: 900 };

const RED = '\u001b[31m';
const GREEN = '\u001b[32m';
const YELLOW = '\u001b[33m';
const DIM = '\u001b[2m';
const BOLD = '\u001b[1m';
const RESET = '\u001b[0m';
const dim = (s) => `${DIM}${s}${RESET}`;

let passed = 0;
const failures = [];
const warnings = [];
const notApplicable = [];
const record = [];
// Read by the tests, which check that a notice reaches the Summary and the --json record.
export const auditLog = { warnings, record };

const ok = (label, detail = '') => {
  passed += 1;
  record.push({ level: 'pass', label, detail });
  console.log(`${GREEN}  ✓${RESET} ${label}${detail ? ` ${DIM}${detail}${RESET}` : ''}`);
};
const bad = (label, detail) => {
  failures.push(`${label} — ${detail}`);
  record.push({ level: 'fail', label, detail });
  console.log(`${RED}  ✗${RESET} ${label}\n${DIM}      ${detail}${RESET}`);
};
const warn = (label, detail) => {
  warnings.push(`${label} — ${detail}`);
  record.push({ level: 'warn', label, detail });
  console.log(`${YELLOW}  !${RESET} ${label} ${DIM}${detail}${RESET}`);
};
// A check the route declares has nothing to examine. Kept out of `passed`.
const skip = (label, detail) => {
  notApplicable.push(`${label} — ${detail}`);
  record.push({ level: 'skip', label, detail });
  console.log(`${DIM}  -${RESET} ${label} ${DIM}${detail}${RESET}`);
};
const section = (title) => console.log(`\n${BOLD}${title}${RESET}`);

// Under `--start --with-api` this process owns the API, so a table that never goes live is a failure
// rather than a warning.
const OWNS_API = START && WITH_API;

const unproven = (label, detail) => {
  if (OWNS_API) bad(label, `${detail} (this run started the API itself, so there is nothing else to blame)`);
  else warn(label, detail);
};

class Page {
  #socket;
  #nextId = 1;
  #replies = new DevtoolsReplies();
  #handlers = new Map();
  #noticeSeeded = false;

  constructor(socket) {
    this.#socket = socket;
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data));
      if (message.method !== undefined) {
        for (const handler of this.#handlers.get(message.method) ?? []) handler(message.params);
      }
      this.#replies.settle(message);
    });
    socket.addEventListener('close', () => this.#replies.fail(new Error('the DevTools socket closed')));
  }

  static async open(wsUrl) {
    const socket = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', () => reject(new Error(`could not connect to ${wsUrl}`)), {
        once: true,
      });
    });
    return new Page(socket);
  }

  /** Returns the unsubscribe. */
  on(method, handler) {
    this.#handlers.set(method, [...(this.#handlers.get(method) ?? []), handler]);
    return () => {
      this.#handlers.set(
        method,
        (this.#handlers.get(method) ?? []).filter((h) => h !== handler),
      );
    };
  }

  send(method, params = {}) {
    const id = this.#nextId++;
    const reply = this.#replies.expect(id, method);
    try {
      this.#socket.send(JSON.stringify({ id, method, params }));
    } catch (error) {
      this.#replies.fail(error);
    }
    return reply;
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails !== undefined) {
      throw new Error(`page threw: ${result.exceptionDetails.exception?.description ?? 'unknown'}`);
    }
    return result.result.value;
  }

  async press(key, { shift = false } = {}) {
    const visibilityNow = () => this.evaluate('document.visibilityState').catch(() => null);
    const before = await visibilityNow();
    await this.dispatchKey(key, { shift });
    // A hidden tab's renderer drops to background priority, and under load its worker starved for 30 s.
    const after = await visibilityNow();
    if (after === 'hidden') {
      const others = await this.send('Target.getTargets').catch(() => ({ targetInfos: [] }));
      const front = others.targetInfos.filter((t) => t.type === 'page' && t.url.startsWith('chrome'));
      bad(
        'Audited tab hidden',
        before === 'hidden'
          ? `the audited tab was already hidden before ${shift ? 'Shift+' : ''}${key} (a covered window?)`
          : `pressing ${shift ? 'Shift+' : ''}${key} hid the audited tab` +
              (front.length > 0 ? ` behind ${front.map((t) => t.url).join(', ')}` : ''),
      );
      await this.send('Page.bringToFront');
    }
  }

  // `Input.dispatchKeyEvent` with the Windows virtual key code. A page-script event is untrusted and
  // gets no default action.
  async dispatchKey(key, { shift = false } = {}) {
    const KEYS = {
      Tab: { windowsVirtualKeyCode: 9, text: '\t' },
      Enter: { windowsVirtualKeyCode: 13, text: '\r' },
      Escape: { windowsVirtualKeyCode: 27 },
      Space: { windowsVirtualKeyCode: 32, text: ' ', code: 'Space', keyName: ' ' },
      ArrowLeft: { windowsVirtualKeyCode: 37 },
      ArrowUp: { windowsVirtualKeyCode: 38 },
      ArrowRight: { windowsVirtualKeyCode: 39 },
      ArrowDown: { windowsVirtualKeyCode: 40 },
      Home: { windowsVirtualKeyCode: 36 },
      End: { windowsVirtualKeyCode: 35 },
    };
    const spec =
      KEYS[key] ??
      (/^[a-z]$/u.test(key)
        ? {
            windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0),
            code: `Key${key.toUpperCase()}`,
            text: key,
          }
        : undefined);
    if (spec === undefined) throw new Error(`no key spec for ${key}`);
    const base = {
      key: spec.keyName ?? key,
      code: spec.code ?? key,
      // No `nativeVirtualKeyCode`. On macOS an Escape, arrow or Home carrying the Windows code opened
      // chrome://settings/help in front of the audited tab.
      windowsVirtualKeyCode: spec.windowsVirtualKeyCode,
      modifiers: shift ? 8 : 0,
    };
    // `keyDown` (carrying `text`), not `rawKeyDown`. With `rawKeyDown` Enter on a link fires `keydown`
    // but Chrome performs no default action.
    await this.send('Input.dispatchKeyEvent', {
      type: spec.text === undefined ? 'rawKeyDown' : 'keyDown',
      ...base,
      ...(spec.text === undefined ? {} : { text: spec.text, unmodifiedText: spec.text }),
    });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    await delay(30);
  }

  async seedNotice() {
    await seedEntryNotice(this);
    this.#noticeSeeded = true;
  }

  /** `Page.reload` returns before the old document goes, so its marker must be seen to vanish. */
  async reload() {
    await this.evaluate('window.__prlBeforeReload = true');
    await this.send('Page.reload');
    for (let attempt = 0; attempt < 100; attempt += 1) {
      await delay(100);
      const fresh = await this.evaluate(
        "window.__prlBeforeReload === undefined && document.readyState === 'complete'",
      ).catch(() => false);
      if (fresh) return;
    }
    throw new Error('the reload did not replace the document');
  }

  async goto(url, { settleDelay = 250 } = {}) {
    await this.send('Page.navigate', { url });
    // `next start` streams, so `load` can fire before the client bundle attaches its handlers.
    for (let attempt = 0; attempt < 100; attempt += 1) {
      await delay(100);
      const state = await this.evaluate(
        '(() => ({ ready: document.readyState, url: location.href }))()',
      ).catch(() => null);
      if (state === null || state.ready !== 'complete') continue;
      if (state.url.startsWith(url.split('?')[0])) {
        if (settleDelay > 0) await delay(settleDelay);
        if (this.#noticeSeeded) await assertEntryNoticeAbsent(this, url);
        return;
      }
    }
    throw new Error(`${url} did not finish loading`);
  }

  close() {
    this.#socket.close();
  }
}

function stampTabStop(el, root) {
  if (el.dataset === undefined || el.dataset.prlKb !== undefined) return;
  const next = Number(root.dataset.prlKbNext ?? '0') + 1;
  el.dataset.prlKb = String(next);
  root.dataset.prlKbNext = String(next);
}

const describeActive = (stamp) => `(() => {
  const el = document.activeElement;
  if (el === null || el === document.body) return { tag: 'body', name: '', id: '', path: 'body' };
  ${stamp ? `(${stampTabStop})(el, document.documentElement);` : ''}
  const name = (
    el.getAttribute('aria-label') ??
    (el.getAttribute('aria-labelledby') !== null
      ? (document.getElementById(el.getAttribute('aria-labelledby'))?.textContent ?? '')
      : null) ??
    el.textContent ??
    el.getAttribute('title') ??
    ''
  ).replace(/\\s+/g, ' ').trim().slice(0, 60);
  const path = (() => {
    const parts = [];
    let node = el;
    while (node !== null && node !== document.documentElement && parts.length < 6) {
      const siblings = node.parentElement === null ? [] : [...node.parentElement.children];
      parts.unshift(node.tagName.toLowerCase() + '[' + siblings.indexOf(node) + ']');
      node = node.parentElement;
    }
    return parts.join('>');
  })();
  return {
    tag: el.tagName.toLowerCase(),
    role: el.getAttribute('role') ?? '',
    type: el.getAttribute('type') ?? '',
    name,
    id: el.id,
    path,
    // The stable identity the reachability comparison uses. The path is for the reader of the report.
    stamp: el.dataset === undefined ? null : (el.dataset.prlKb ?? null),
    inMain: document.getElementById('prl-main')?.contains(el) === true,
    docIndex: [...document.querySelectorAll('*')].indexOf(el),
  };
})()`;

export const DESCRIBE_ACTIVE = describeActive(false);
// Assign the identity in the same read that records focus, even if the node just mounted.
export const DESCRIBE_TAB_STOP = describeActive(true);

/**
 * Whether focusing this element changed anything visible. It compares the element and its first
 * few ancestors focused against blurred, because `lab.css` draws the ring on the card while the
 * focused link itself has `outline: none`. Reading only the focused node gave 36 false failures.
 */
export const FOCUS_STYLE = `(() => {
  const el = document.activeElement;
  if (el === null || el === document.body) return null;

  const CHAIN = 4;
  const READ = ['outline', 'outlineWidth', 'outlineStyle', 'outlineColor', 'boxShadow',
                'backgroundColor', 'borderColor', 'borderWidth', 'color', 'textDecorationLine',
                'transform', 'filter'];
  const snapshot = () => {
    const parts = [];
    let node = el;
    for (let depth = 0; depth < CHAIN && node !== null; depth += 1) {
      const style = getComputedStyle(node);
      parts.push(READ.map((property) => style[property]).join('|'));
      node = node.parentElement;
    }
    return parts;
  };

  const focused = snapshot();
  // Blur, read, restore. The restore matters: the walk continues from wherever focus is, so a
  // measurement that left the document unfocused would change the very thing it is measuring.
  el.blur();
  const blurred = snapshot();
  el.focus();

  const changedAt = focused.findIndex((value, index) => value !== blurred[index]);
  const own = getComputedStyle(el);
  return {
    outlineWidth: Number.parseFloat(own.outlineWidth) || 0,
    boxShadow: own.boxShadow === 'none' ? '' : own.boxShadow,
    changedAt,
    visible: changedAt >= 0,
  };
})()`;

// Built from the standard focusable selector and filtered by visibility.
export const FOCUSABLE_SET = `(() => {
  const SELECTOR = [
    'a[href]', 'button', 'input', 'select', 'textarea', 'summary',
    '[tabindex]', '[contenteditable="true"]',
  ].join(',');
  const visible = (el) => {
    if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') return false;
    if (el.getAttribute('tabindex') === '-1') return false;
    if (el.closest('[aria-hidden="true"]') !== null) return false;
    if (el.closest('details:not([open])') !== null && el.tagName.toLowerCase() !== 'summary') return false;
    const rects = el.getClientRects();
    if (rects.length === 0) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
  };
  /**
   * A radio group is ONE tab stop, by design and by specification.
   *
   * Only the checked radio is in the tab order (or the first, when none is checked); the rest are
   * reached with the arrow keys. Counting every radio input as a required tab stop reported every
   * theme switcher and every quiz answer set in this app as "unreachable", which is both wrong and
   * the opposite of the advice: putting them all in the tab order is the accessibility defect, not
   * the fix.
   */
  const skippedRadio = (el) => {
    if (el.tagName.toLowerCase() !== 'input' || el.getAttribute('type') !== 'radio') return false;
    const name = el.getAttribute('name');
    if (name === null || name === '') return false;
    const group = [...document.querySelectorAll('input[type="radio"][name="' + CSS.escape(name) + '"]')];
    const checked = group.find((radio) => radio.checked);
    return checked === undefined ? group[0] !== el : checked !== el;
  };

  return [...document.querySelectorAll(SELECTOR)].filter(visible).filter((el) => !skippedRadio(el)).map((el) => {
    const parts = [];
    let node = el;
    while (node !== null && node !== document.documentElement && parts.length < 6) {
      const siblings = node.parentElement === null ? [] : [...node.parentElement.children];
      parts.unshift(node.tagName.toLowerCase() + '[' + siblings.indexOf(node) + ']');
      node = node.parentElement;
    }
    return { stamp: el.dataset.prlKb ?? null, path: parts.join('>') };
  });
})()`;

/**
 * `aria-label` first, then `textContent`. An action button's `textContent` is `Fold0 units`.
 * It runs in the page via `MATCHER_SOURCE`, so it may not reference any module-scope binding.
 */
export function actionControlName(button) {
  const label = button.getAttribute('aria-label');
  const raw = label !== null && label.trim() !== '' ? label : (button.textContent ?? '');
  return raw.replace(/\s+/gu, ' ').trim();
}

// `(?![\p{L}])` rather than `\b`, because `\b` does not match between `d` and `0` in `Fold0 units`.
export function isPokerActionName(name) {
  return /^(fold|check|call|bet|raise|all[\s-]?in)(?![\p{L}])/iu.test(name);
}

// `String(fn)`, because `\b` inside a template literal is U+0008 BACKSPACE.
const MATCHER_SOURCE = `const prlActionName = ${String(actionControlName)};
const prlIsAction = ${String(isPokerActionName)};`;

/**
 * Every `<button>` with its name and state, the size of the set examined, and the decision row as
 * `ActionBar` groups it (`.prl-action-bar__actions`). A row control the matcher does not recognise
 * fails, because the old matcher found one of three buttons and reported a pass.
 */
const ACTION_CONTROLS = `(() => {
  ${MATCHER_SOURCE}
  const buttons = [...document.querySelectorAll('button')];
  const named = buttons.map((button) => ({
    name: prlActionName(button),
    disabled: button.disabled,
    tabbable: button.tabIndex >= 0,
  }));
  const row = [...document.querySelectorAll('.prl-action-bar__actions button')];
  return {
    scanned: buttons.length,
    actions: named.filter((entry) => prlIsAction(entry.name)),
    sample: named.slice(0, 6).map((entry) => entry.name.slice(0, 40)),
    rowScanned: row.length,
    rowUnmatched: row
      .map((button) => prlActionName(button))
      .filter((name) => !prlIsAction(name))
      .map((name) => name.slice(0, 40)),
  };
})()`;

// Identity is a stamp, not a DOM path, because a client render that mounts or unmounts a node shifts
// sibling indices. Idempotent.
export const STAMP_FOCUSABLE = `(() => {
  const SELECTOR = [
    'a[href]', 'button', 'input', 'select', 'textarea', 'summary',
    '[tabindex]', '[contenteditable="true"]',
  ].join(',');
  let next = Number(document.documentElement.dataset.prlKbNext ?? '0');
  for (const el of document.querySelectorAll(SELECTOR)) {
    if (el.dataset.prlKb === undefined) {
      next += 1;
      el.dataset.prlKb = String(next);
    }
  }
  document.documentElement.dataset.prlKbNext = String(next);
  return next;
})()`;

async function resetFocus(page) {
  await page.evaluate(
    '(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); window.scrollTo(0, 0); })()',
  );
}

// The cap is the trap detector.
async function tabWalk(page) {
  await resetFocus(page);
  const stops = [];
  for (let step = 0; step < 120; step += 1) {
    await page.press('Tab');
    const active = await page.evaluate(DESCRIBE_TAB_STOP);
    if (active.tag === 'body') {
      // Focus left for the browser UI. That completes a cycle.
      if (stops.length > 0) return { stops, cycled: true };
      continue;
    }
    const first = stops[0];
    if (first !== undefined && (active.stamp ?? active.path) === (first.stamp ?? first.path)) {
      return { stops, cycled: true };
    }
    const style = await page.evaluate(FOCUS_STYLE);
    stops.push({ ...active, focus: style });
  }
  return { stops, cycled: false };
}

const WAIT_FOR_ROUTE_PAINT = settledPaintSource(ROUTE_VIEWPORT.width);

async function tabCensus(page) {
  await page.evaluate(STAMP_FOCUSABLE);
  const walked = await tabWalk(page);
  // The worker can commit while Tab is moving. Census the controls only after that paint settles.
  await page.evaluate(WAIT_FOR_ROUTE_PAINT);
  await page.evaluate(STAMP_FOCUSABLE);
  const declared = await page.evaluate(FOCUSABLE_SET);
  const reached = new Set(walked.stops.map((stop) => stop.stamp).filter((stamp) => stamp !== null));
  const misses = declared.filter((entry) => !reached.has(entry.stamp));
  return { ...walked, misses, checked: declared.length };
}

// One walk of the settled page. A miss is a failure, not a retry: refusing beats a second chance.
export async function auditFocusReach(page) {
  await page.evaluate(WAIT_FOR_ROUTE_PAINT);
  return await tabCensus(page);
}

/** Set once the offline web app answers; `null` leaves its routes reported as not measured. */
const offlineWeb = { origin: null };

export async function auditRoute(page, route) {
  const origin = route.offline === true ? offlineWeb.origin : WEB_ORIGIN;
  const where = route.offline === true ? `${route.path} on ${OFFLINE_WEB_ORIGIN}` : route.path;
  section(`${route.title}  ${DIM}${where}${RESET}`);
  if (origin === null) {
    const detail = START
      ? 'the web app with no API behind it did not start, so this route was not measured'
      : 'not measured: no web app with no API behind it; pass --start, or --offline-web <origin>';
    if (START) bad(`${route.title}: server`, detail);
    else warn(`${route.title}: server`, detail);
    return;
  }
  await page.goto(`${origin}${route.path}`, { settleDelay: 0 });
  if (route.expect !== undefined && (await page.evaluate(route.expect.test)) !== true) {
    bad(
      `${route.title}: state`,
      `the page is not ${route.expect.what}, so this route's coverage was not measured`,
    );
    return;
  }

  const reach = await auditFocusReach(page);
  const { stops, cycled } = reach;
  const unreachable = reach.misses;

  if (stops.length === 0) {
    bad(`${route.title}: tab order`, 'Tab reached no control at all on this page');
    return;
  }
  ok(`${route.title}: ${stops.length} control(s) reached by Tab`);

  if (cycled) ok(`${route.title}: the tab order cycles — no keyboard trap`);
  else {
    bad(
      `${route.title}: keyboard trap`,
      `Tab did not return to the first control within 120 presses; it was last on ${stops.at(-1)?.path}`,
    );
  }

  if (unreachable.length === 0) {
    ok(`${route.title}: every focusable control is reachable`, `${reach.checked} checked`);
  } else {
    bad(
      `${route.title}: unreachable controls`,
      `${unreachable.length} focusable element(s) are never reached by Tab: ${unreachable
        .slice(0, 4)
        .map((entry) => entry.path)
        .join(', ')}`,
    );
  }

  const outOfOrder = [];
  for (let index = 1; index < stops.length; index += 1) {
    const previous = stops[index - 1];
    const current = stops[index];
    if (current.docIndex < previous.docIndex) {
      outOfOrder.push(`${previous.name || previous.path} → ${current.name || current.path}`);
    }
  }
  if (outOfOrder.length === 0) ok(`${route.title}: focus order follows the document`);
  else {
    bad(
      `${route.title}: focus order`,
      `${outOfOrder.length} backward jump(s): ${outOfOrder.slice(0, 3).join('; ')}`,
    );
  }

  const invisible = stops.filter((stop) => stop.focus === null || stop.focus.visible !== true);
  if (invisible.length === 0) ok(`${route.title}: every stop has a visible focus indicator`);
  else {
    bad(
      `${route.title}: invisible focus`,
      `${invisible.length} stop(s) show no outline and no box-shadow: ${invisible
        .slice(0, 4)
        .map((stop) => stop.name || stop.path)
        .join(', ')}`,
    );
  }

  const first = stops[0];
  if (first !== undefined && /skip to main/i.test(first.name)) {
    ok(`${route.title}: the skip link is the first stop`);
    // A clean load, because the walk may have left `#prl-main` on the URL and a link to the current
    // fragment is a no-op in Chrome.
    await page.goto(`${origin}${route.path}`);
    await resetFocus(page);
    await page.press('Tab');
    await page.press('Enter');
    await delay(200);
    const afterSkip = await page.evaluate(
      `(() => { const el = document.activeElement; const main = document.getElementById('prl-main'); return { inMain: main !== null && (main === el || main.contains(el)), hash: location.hash, tag: el === null ? 'null' : el.tagName.toLowerCase() }; })()`,
    );
    // Check focus, not the hash. The hash survives from the previous route.
    if (afterSkip.inMain) {
      ok(`${route.title}: Enter on the skip link moves focus into <main>`);
    } else {
      bad(`${route.title}: skip link`, `Enter left focus on <${afterSkip.tag}> and did not reach <main>`);
    }
  } else {
    bad(`${route.title}: skip link`, `the first stop is "${first?.name ?? '(none)'}", not the skip link`);
  }

  await resetFocus(page);
  for (let step = 0; step < 3; step += 1) await page.press('Tab');
  const forward = await page.evaluate(DESCRIBE_ACTIVE);
  await page.press('Tab', { shift: true });
  const back = await page.evaluate(DESCRIBE_ACTIVE);
  if (back.path !== forward.path) ok(`${route.title}: Shift+Tab moves backwards`);
  else bad(`${route.title}: Shift+Tab`, `focus stayed on ${forward.path}, so it cannot be left backwards`);

  if (route.extra !== undefined) {
    const extras = Array.isArray(route.extra) ? route.extra : [route.extra];
    for (const extra of extras) await extra(page, route);
  }
}

/** The home hand as a keyboard reader meets it. */
export const HOME_HAND = `(() => {
  const painted = (name) => {
    const found = document.querySelector('.prl-spot__' + name);
    return found !== null && found.getClientRects().length > 0;
  };
  const el = document.activeElement;
  return {
    answer: painted('answer'),
    fold: painted('line--fold'),
    call: painted('line--call'),
    focus: el === null || el === document.body ? 'body' : (el.value ?? el.textContent).trim(),
  };
})()`;

// A reload can keep the last pick, so the radios go back to how the server sent them.
const BEFORE_HOME_HAND = `(() => {
  for (const radio of document.querySelectorAll('.prl-spot__radio')) radio.checked = radio.defaultChecked;
  const link = document.querySelector('.prl-home__guardrail a');
  link?.focus();
  return link !== null && document.activeElement === link;
})()`;

/** Each key pressed on the home hand and what must be on screen after it. */
export const HOME_HAND_STEPS = [
  { key: 'Tab', want: { answer: false, fold: false, call: false, focus: 'fold' } },
  { key: 'Space', want: { answer: true, fold: true, call: false, focus: 'fold' } },
  { key: 'ArrowRight', want: { answer: true, fold: false, call: true, focus: 'call' } },
  { key: 'Tab', want: { answer: true, fold: false, call: true, focus: 'How to price a call' } },
];

/** Null when the page is in the state a step wants. */
export function homeHandVerdict(seen, want) {
  const wrong = Object.keys(want).filter((name) => seen[name] !== want[name]);
  if (wrong.length === 0) return null;
  return wrong.map((name) => `${name} is ${String(seen[name])}, expected ${String(want[name])}`).join('; ');
}

export async function checkHomeHand(page, route) {
  if (!(await page.evaluate(BEFORE_HOME_HAND))) {
    bad(`${route.title}: hand`, 'could not focus the link before the hand');
    return;
  }
  for (const { key, want } of HOME_HAND_STEPS) {
    await page.press(key);
    const problem = homeHandVerdict(await page.evaluate(HOME_HAND), want);
    if (problem !== null) {
      bad(`${route.title}: hand`, `after ${key}, ${problem}`);
      return;
    }
  }
  ok(`${route.title}: a choice opens the answer, and the next Tab reaches its link`);
}

export async function checkDisclosures(page, route) {
  const count = await page.evaluate(`document.querySelectorAll('details > summary').length`);
  if (count === 0) {
    bad(
      `${route.title}: disclosure`,
      'wired for disclosures, but the render has no <details> with a <summary>',
    );
    return;
  }
  const worked = await page.evaluate(
    `(() => { const s = document.querySelector('details > summary'); if (s === null) return false; s.focus(); return document.activeElement === s; })()`,
  );
  if (!worked) {
    warn(`${route.title}: disclosure`, 'a <summary> would not take focus');
    return;
  }
  await page.press('Enter');
  await delay(150);
  const opened = await page.evaluate(`document.querySelector('details')?.open === true`);
  await page.press('Enter');
  await delay(150);
  const closed = await page.evaluate(`document.querySelector('details')?.open === false`);
  if (opened && closed) ok(`${route.title}: disclosures open and close on Enter`, `${count} on the page`);
  else
    bad(
      `${route.title}: disclosure`,
      `Enter did not toggle a <details> (opened=${opened}, closed=${closed})`,
    );
}

async function checkSliders(page, route) {
  const sliders = await page.evaluate(
    `[...document.querySelectorAll('input[type="range"], [role="slider"]')].map((el, index) => ({
      index,
      label: (el.getAttribute('aria-label') ?? el.closest('label')?.textContent ?? '').replace(/\\s+/g, ' ').trim().slice(0, 40),
      hasNumericAlternative: el.form !== null || document.querySelector('input[type="number"]') !== null,
      min: el.getAttribute('min') ?? el.getAttribute('aria-valuemin'),
      max: el.getAttribute('max') ?? el.getAttribute('aria-valuemax'),
      now: el.getAttribute('aria-valuenow') ?? el.value ?? null,
      text: el.getAttribute('aria-valuetext'),
    }))`,
  );
  if (sliders.length === 0) return;

  for (const slider of sliders) {
    const before = await page.evaluate(
      `(() => {
        const el = [...document.querySelectorAll('input[type="range"], [role="slider"]')][${slider.index}];
        el.focus();
        return el.value ?? el.getAttribute('aria-valuenow');
      })()`,
    );
    await page.press('ArrowRight');
    await page.press('ArrowRight');
    const after = await page.evaluate(
      `(() => {
        const el = [...document.querySelectorAll('input[type="range"], [role="slider"]')][${slider.index}];
        return el.value ?? el.getAttribute('aria-valuenow');
      })()`,
    );
    const label = slider.label || `slider ${slider.index}`;
    if (String(before) !== String(after)) {
      ok(`${route.title}: "${label}" moves with the arrow keys`, `${before} → ${after}`);
    } else {
      bad(
        `${route.title}: slider`,
        `"${label}" did not change on ArrowRight (${before}), so it is pointer-only`,
      );
    }
    if (slider.min === null || slider.max === null) {
      warn(`${route.title}: slider semantics`, `"${label}" declares no min/max, so its range is unannounced`);
    }
  }
}

// Returns `null` when the row is present but every control is disabled.
const ARM_FIRST_ACTION = `(() => {
  ${MATCHER_SOURCE}
  const target = [...document.querySelectorAll('button')]
    .filter((button) => prlIsAction(prlActionName(button)))
    .find((button) => !button.disabled);
  if (target === undefined) return null;
  window.__prlKeyProbe = { pressed: false };
  target.addEventListener('click', () => { window.__prlKeyProbe.pressed = true; }, { once: true });
  target.focus();
  return prlActionName(target).slice(0, 40);
})()`;

/**
 * A route must declare `actionControls`. `'required'` with nothing found fails. `'until-seated'`
 * is not applicable. Each probe reloads, because `TableStage` disables the row after a press.
 */
async function checkPokerActions(page, route) {
  const expectation = route.actionControls;
  if (expectation !== 'required' && expectation !== 'until-seated') {
    bad(
      `${route.title}: poker actions`,
      'this route runs the poker-action check without declaring `actionControls`, so there is ' +
        'nothing to compare what was found against. Declare `required` or `until-seated` in ROUTES.',
    );
    return;
  }

  const found = await page.evaluate(ACTION_CONTROLS);
  const actions = found.actions;

  if (found.rowUnmatched.length > 0) {
    bad(
      `${route.title}: poker actions`,
      `the decision row holds ${found.rowUnmatched.length} control(s) this audit does not recognise ` +
        `as a poker action: ${found.rowUnmatched.join(' | ')}. Everything asserted below would be ` +
        'true of a subset of the row, which is not what it says. Fix `isPokerActionName`.',
    );
  }

  if (actions.length === 0) {
    const seen = found.sample.filter((name) => name !== '').join(' | ');
    const detail =
      `${found.scanned} button(s) examined, ${found.rowScanned} of them in a decision row, none ` +
      'named for a poker action' +
      (seen === '' ? '' : `. Names seen: ${seen}`);
    if (expectation === 'required') {
      bad(
        `${route.title}: poker actions`,
        `${detail}. This route renders the decision row, so either the row is gone (rowScanned=0) ` +
          'or the audit can no longer recognise what is in it. Both are failures; neither is an ' +
          'idle table.',
      );
    } else {
      skip(
        `${route.title}: poker actions`,
        `no seat has been taken on this route, so there is no decision to offer (${detail}). ` +
          'A live table with a seat is exercised by the private-table journey below.',
      );
    }
    return;
  }
  ok(
    `${route.title}: ${actions.length} action control(s) found among ${found.scanned} button(s)`,
    actions.map((action) => action.name.slice(0, 28)).join(' | '),
  );

  const untabbable = actions.filter((action) => !action.tabbable);
  if (untabbable.length === 0) {
    ok(
      `${route.title}: every poker action is in the tab order`,
      actions.map((action) => action.name.slice(0, 28)).join(', '),
    );
  } else {
    bad(
      `${route.title}: poker actions`,
      `${untabbable.length} action control(s) are not tabbable: ${untabbable
        .map((action) => action.name.slice(0, 28))
        .join(', ')}`,
    );
  }

  const operable = await page.evaluate(ARM_FIRST_ACTION);
  if (operable === null) {
    const detail = `all ${actions.length} action control(s) are disabled, so neither Enter nor Space was tested`;
    if (expectation === 'required') bad(`${route.title}: poker actions`, detail);
    else skip(`${route.title}: poker actions`, detail);
    return;
  }
  await page.press('Enter');
  const viaEnter = await page.evaluate('window.__prlKeyProbe?.pressed === true');
  if (viaEnter) ok(`${route.title}: "${operable}" activates on Enter`);
  else bad(`${route.title}: poker actions`, `"${operable}" took focus but did not respond to Enter`);

  // From a fresh document, because the Enter above disabled the row.
  await page.goto(`${WEB_ORIGIN}${route.path}`);
  const rearmed = await page.evaluate(ARM_FIRST_ACTION);
  if (rearmed === null) {
    bad(
      `${route.title}: poker actions`,
      'no enabled action control after reloading the route, so Space was never tested',
    );
  } else {
    await page.press('Space');
    const viaSpace = await page.evaluate('window.__prlKeyProbe?.pressed === true');
    if (viaSpace) ok(`${route.title}: "${rearmed}" activates on Space`);
    else bad(`${route.title}: poker actions`, `"${rearmed}" did not respond to Space`);
  }

  await page.goto(`${WEB_ORIGIN}${route.path}`);
  await checkSliders(page, route);
}

/**
 * `hidden` for anything a reader never meets, so the decorative `<img alt="">` inside a named card is not
 * held to a name of its own. A strip of named cards carries their names. Runs stringified in the page.
 */
export function cardElementVerdict(el) {
  for (let node = el; node !== null; node = node.parentElement) {
    if (node.getAttribute('aria-hidden') === 'true') return 'hidden';
  }
  if ((el.getAttribute('aria-label') ?? '').trim() !== '') return 'named';
  if ((el.textContent ?? '').trim() !== '') return 'named';
  const pending = [...el.children];
  while (pending.length > 0) {
    const node = pending.pop();
    if (node.getAttribute('aria-hidden') === 'true') continue;
    if (/visually-hidden|prl-sr-only/u.test(node.getAttribute('class') ?? '')) return 'named';
    const label = (node.getAttribute('aria-label') ?? '').trim();
    if (node.getAttribute('role') === 'img' && label !== '') return 'named';
    pending.push(...node.children);
  }
  return 'unnamed';
}

async function checkCardText(page, route) {
  const cards = await page.evaluate(
    `(() => {
      const verdict = ${String(cardElementVerdict)};
      const nodes = [...document.querySelectorAll('[class*="card"], [data-rank], [data-suit]')].filter(
        (el) => el.getClientRects().length > 0,
      );
      const judged = nodes.map((el) => ({ el, verdict: verdict(el) }));
      const unnamed = judged
        .filter((entry) => entry.verdict === 'unnamed')
        .map((entry) => [entry.el.tagName.toLowerCase(), ...entry.el.classList].join('.'));
      const hidden = judged.filter((entry) => entry.verdict === 'hidden').length;
      return { total: nodes.length - hidden, hidden, unnamed };
    })()`,
  );
  // A route that runs this check shows cards, so finding none means the selector stopped matching.
  if (cards.total === 0) {
    bad(`${route.title}: card text`, 'found no visible card element a reader meets');
    return;
  }
  if (cards.unnamed.length === 0) {
    ok(
      `${route.title}: every card element carries text`,
      `${cards.total} checked, ${cards.hidden} hidden from readers skipped`,
    );
  } else {
    warn(
      `${route.title}: card text`,
      `${cards.unnamed.length} of ${cards.total} card elements carry neither text nor a label: ` +
        [...new Set(cards.unnamed)].join(', '),
    );
  }
}

async function checkFocusSurvivesUpdate(page, route) {
  const setup = await page.evaluate(
    `(() => {
      const target = [...document.querySelectorAll('details > summary, button')].find(
        (el) => el.getClientRects().length > 0,
      );
      if (target === undefined) return null;
      target.focus();
      return (target.textContent ?? '').replace(/\\s+/g, ' ').trim().slice(0, 40);
    })()`,
  );
  if (setup === null) return;
  await page.press('Enter');
  await delay(400);
  const after = await page.evaluate(
    '(() => ({ isBody: document.activeElement === document.body || document.activeElement === null }))()',
  );
  if (!after.isBody) ok(`${route.title}: focus survives the update it triggered`, `on "${setup}"`);
  else bad(`${route.title}: focus lost`, `activating "${setup}" dropped focus to <body>`);
}

// Below 860px the destinations move into a `role="dialog"` sheet with a focus trap.
async function auditNarrowViewport(page) {
  section(`Narrow viewport — the menu sheet  ${DIM}390x844${RESET}`);
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });
  try {
    await page.goto(`${WEB_ORIGIN}/learn`);

    const trigger = await page.evaluate(
      `(() => {
        const button = [...document.querySelectorAll('button')].find(
          (b) => /menu/i.test(b.textContent ?? '') && b.getClientRects().length > 0,
        );
        if (button === undefined) return null;
        button.focus();
        return { expanded: button.getAttribute('aria-expanded'), controls: button.getAttribute('aria-controls') };
      })()`,
    );
    if (trigger === null) {
      bad('Narrow viewport: menu', 'no visible menu trigger at 390px, so the destinations are unreachable');
      return;
    }
    ok('Narrow viewport: the menu trigger is on screen and focusable', `aria-expanded=${trigger.expanded}`);

    await page.press('Enter');
    await delay(300);
    const opened = await page.evaluate(
      `(() => {
        const dialog = document.querySelector('[role="dialog"]');
        const button = [...document.querySelectorAll('button')].find((b) => /menu/i.test(b.textContent ?? ''));
        return {
          expanded: button?.getAttribute('aria-expanded') ?? null,
          open: dialog !== null && !dialog.hasAttribute('hidden'),
          modal: dialog?.getAttribute('aria-modal') ?? null,
          focusInside: dialog !== null && dialog.contains(document.activeElement),
          activeName: (document.activeElement?.textContent ?? '').replace(/\\s+/g, ' ').trim().slice(0, 30),
        };
      })()`,
    );
    if (opened.open && opened.expanded === 'true')
      ok('Narrow viewport: Enter opens the sheet, and aria-expanded says so');
    else
      bad(
        'Narrow viewport: menu',
        `Enter did not open it (open=${opened.open}, expanded=${opened.expanded})`,
      );

    if (opened.modal === 'true') ok('Narrow viewport: the sheet is a modal dialog');
    else warn('Narrow viewport: menu', 'the sheet is not marked aria-modal');

    if (opened.focusInside)
      ok('Narrow viewport: focus moves into the sheet on open', `on "${opened.activeName}"`);
    else bad('Narrow viewport: menu', `focus stayed outside the sheet, on "${opened.activeName}"`);

    // The sheet must fill the viewport: a header `backdrop-filter` can make the fixed sheet 76px tall
    // while every keyboard check passes. `elementFromPoint` checks what a tap hits.
    const geometry = await page.evaluate(
      `(() => {
        const dialog = document.querySelector('[role="dialog"]');
        if (dialog === null || dialog.hasAttribute('hidden')) return null;
        const box = dialog.getBoundingClientRect();
        const links = [...dialog.querySelectorAll('a[href]')];
        const unreachable = links.filter((link) => {
          const r = link.getBoundingClientRect();
          const x = r.left + Math.min(8, r.width / 2);
          const y = r.top + Math.min(8, r.height / 2);
          if (y >= window.innerHeight) return false;
          return !link.contains(document.elementFromPoint(x, y));
        });
        return {
          height: Math.round(box.height),
          viewport: window.innerHeight,
          links: links.length,
          firstUnreachable: unreachable[0]?.textContent.replace(/\\s+/g, ' ').trim().slice(0, 30) ?? null,
          unreachable: unreachable.length,
        };
      })()`,
    );
    if (geometry === null) bad('Narrow viewport: menu', 'the sheet was not open to measure');
    else if (geometry.links === 0) bad('Narrow viewport: menu', 'the open sheet holds no links to measure');
    else if (geometry.height < geometry.viewport - 1 || geometry.unreachable > 0)
      bad(
        'Narrow viewport: menu',
        `the open sheet is ${geometry.height}px of a ${geometry.viewport}px viewport and ` +
          `${geometry.unreachable} of ${geometry.links} on-screen links are not under the pointer ` +
          `(first: "${geometry.firstUnreachable}")`,
      );
    else
      ok(
        'Narrow viewport: the open sheet fills the viewport and every on-screen link takes a tap',
        `${geometry.height}px, ${geometry.links} links`,
      );

    let escaped = null;
    for (let step = 0; step < 25 && escaped === null; step += 1) {
      await page.press('Tab');
      const where = await page.evaluate(
        `(() => {
          const dialog = document.querySelector('[role="dialog"]');
          return {
            inside: dialog !== null && dialog.contains(document.activeElement),
            name: (document.activeElement?.textContent ?? '').replace(/\\s+/g, ' ').trim().slice(0, 30),
          };
        })()`,
      );
      if (!where.inside) escaped = where.name;
    }
    if (escaped === null) ok('Narrow viewport: Tab is held inside the open sheet — the trap works');
    else bad('Narrow viewport: menu', `Tab escaped the open sheet onto "${escaped}"`);

    let escapedBack = null;
    for (let step = 0; step < 25 && escapedBack === null; step += 1) {
      await page.press('Tab', { shift: true });
      const where = await page.evaluate(
        `(() => {
          const dialog = document.querySelector('[role="dialog"]');
          return { inside: dialog !== null && dialog.contains(document.activeElement) };
        })()`,
      );
      if (!where.inside) escapedBack = 'yes';
    }
    if (escapedBack === null) ok('Narrow viewport: Shift+Tab is held inside the sheet too');
    else bad('Narrow viewport: menu', 'Shift+Tab escaped the open sheet');

    await page.press('Escape');
    await delay(300);
    const closed = await page.evaluate(
      `(() => {
        const dialog = document.querySelector('[role="dialog"]');
        const button = [...document.querySelectorAll('button')].find((b) => /menu/i.test(b.textContent ?? ''));
        return {
          open: dialog !== null && !dialog.hasAttribute('hidden'),
          expanded: button?.getAttribute('aria-expanded') ?? null,
          onTrigger: button !== undefined && document.activeElement === button,
          activeTag: document.activeElement?.tagName ?? 'null',
        };
      })()`,
    );
    if (!closed.open && closed.expanded !== 'true') ok('Narrow viewport: Escape closes the sheet');
    else bad('Narrow viewport: menu', 'Escape did not close the sheet — that is a keyboard trap');

    if (closed.onTrigger) ok('Narrow viewport: focus returns to the trigger that opened it');
    else bad('Narrow viewport: menu', `focus went to <${closed.activeTag}> instead of back to the trigger`);

    // The units disclosure must open on screen. At 360 and 411 it began at x=-40.
    const note = await page.evaluate(
      `(() => {
        const toggle = document.querySelector('.prl-shell__header .prl-units__toggle');
        if (toggle === null || toggle.getClientRects().length === 0)
          return document.querySelector('.prl-shell__header .prl-units__word')?.textContent ?? '';
        toggle.focus();
        return true;
      })()`,
    );
    // "units offline" has no disclosure by design, so name it: the cause is then the session read.
    if (note !== true)
      bad(
        'Narrow viewport: units',
        String(note).includes('offline')
          ? 'no units disclosure, because the bar says "units offline": the session read failed'
          : 'no visible units disclosure in the bar to open',
      );
    else {
      await page.press('Enter');
      await delay(200);
      const placed = await page.evaluate(
        `(() => {
          const panel = document.querySelector('.prl-shell__header .prl-units__note');
          if (panel === null || panel.hidden) return null;
          const r = panel.getBoundingClientRect();
          return { left: Math.round(r.left), right: Math.round(r.right), width: window.innerWidth };
        })()`,
      );
      if (placed === null) bad('Narrow viewport: units', 'Enter on the "i" did not open the explanation');
      else if (placed.left < 0 || placed.right > placed.width)
        bad(
          'Narrow viewport: units',
          `the explanation spans x=${placed.left} to ${placed.right} in a ${placed.width}px viewport`,
        );
      else
        ok(
          'Narrow viewport: the units explanation opens inside the viewport',
          `x=${placed.left} to ${placed.right} of ${placed.width}`,
        );

      // It must close on Escape with focus back on the `i`, measured from the page.
      if (placed !== null) {
        await page.press('Escape');
        await delay(200);
        const dismissed = await page.evaluate(
          `(() => {
            const toggle = document.querySelector('.prl-shell__header .prl-units__toggle');
            const panel = document.querySelector('.prl-shell__header .prl-units__note');
            return {
              shown: panel !== null && !panel.hidden && panel.getClientRects().length > 0,
              expanded: toggle?.getAttribute('aria-expanded') ?? null,
              onToggle: toggle !== null && document.activeElement === toggle,
              activeTag: document.activeElement?.tagName ?? 'null',
            };
          })()`,
        );
        if (dismissed.shown || dismissed.expanded !== 'false')
          bad('Narrow viewport: units', 'Escape did not close the units explanation');
        else if (!dismissed.onToggle)
          bad('Narrow viewport: units', `Escape closed it but left focus on <${dismissed.activeTag}>`);
        else ok('Narrow viewport: the units explanation closes on Escape, focus back on the "i"');
      }
    }
  } finally {
    await page.send('Emulation.clearDeviceMetricsOverride');
  }
}

/**
 * Walk backwards from the bottom at the narrowest supported width so each stop needs to scroll.
 * The skip link is excluded because it paints over the bar.
 */
async function auditStickyBarOcclusion(page) {
  section(`Narrow viewport — nothing focusable lands under the bar  ${DIM}360x640${RESET}`);
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 360,
    height: 640,
    deviceScaleFactor: 2,
    mobile: true,
  });
  const FOCUSABLE =
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), ' +
    'textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
  try {
    for (const path of ['/review', '/lab', '/record', '/learn/pot-odds']) {
      await page.goto(`${WEB_ORIGIN}${path}`);

      // Force instant scrolling. `reset.css` sets `scroll-behavior: smooth`, so a rectangle read after a
      // key is mid-flight. The 4px floor skips a 1px visually hidden radio that scrolls the page to y=0.
      const started = await page.evaluate(
        `(() => {
          const root = document.documentElement;
          root.style.scrollBehavior = 'auto';
          if (document.querySelector('.prl-shell__header') === null) {
            return { ok: false, why: 'no sticky bar on this page' };
          }
          window.scrollTo(0, root.scrollHeight);
          const visible = [...document.querySelectorAll(${JSON.stringify(FOCUSABLE)})].filter((element) => {
            const box = element.getBoundingClientRect();
            return box.width >= 4 && box.height >= 4;
          });
          const last = visible.at(-1);
          if (last === undefined) return { ok: false, why: 'no visible focusable control' };
          last.focus();
          window.scrollTo(0, root.scrollHeight);
          return { ok: true, scrollY: Math.round(window.scrollY), viewport: window.innerHeight };
        })()`,
      );
      if (started.ok !== true) {
        bad(`Sticky bar: ${path}`, `${started.why}, so nothing could be walked`);
        continue;
      }
      // A walk that starts at the top never scrolls. Refuse it.
      if (started.scrollY < started.viewport) {
        bad(
          `Sticky bar: ${path}`,
          `the page would not scroll to its end before the walk (scrollY ${started.scrollY}), so a ` +
            'backwards walk from here proves nothing',
        );
        continue;
      }

      const offenders = [];
      let stops = 0;
      let barHeight = 0;
      let padding = '';
      for (let step = 0; step < 45; step += 1) {
        await page.press('Tab', { shift: true });
        const stop = await page.evaluate(
          `(() => {
            const element = document.activeElement;
            const header = document.querySelector('.prl-shell__header');
            if (element === null || header === null || element === document.body) return null;
            if (header.contains(element)) return { skip: true };
            const style = getComputedStyle(element);
            // Painted OVER the bar rather than behind it — the skip link is \`position: fixed\` at
            // z 500 against the bar's 200 — so its geometry says "under" while a reader sees it.
            if (
              style.position === 'fixed' &&
              Number(style.zIndex) > Number(getComputedStyle(header).zIndex || 0)
            ) {
              return { skip: true };
            }
            const box = element.getBoundingClientRect();
            if (box.width < 4 || box.height < 4) return { skip: true };
            const bar = header.getBoundingClientRect();
            return {
              name: (element.textContent ?? element.getAttribute('aria-label') ?? '').trim().slice(0, 44),
              top: Number(box.top.toFixed(1)),
              bottom: Number(box.bottom.toFixed(1)),
              height: Number(box.height.toFixed(1)),
              barBottom: Number(bar.bottom.toFixed(1)),
              barHeight: Number(bar.height.toFixed(1)),
              padding: getComputedStyle(document.documentElement).scrollPaddingBlockStart,
            };
          })()`,
        );
        if (stop === null) break;
        if (stop.skip === true) continue;
        stops += 1;
        barHeight = stop.barHeight;
        padding = stop.padding;
        if (stop.top < stop.barBottom - 1 && stop.bottom > 0) {
          offenders.push(stop);
        }
      }

      if (stops === 0) {
        bad(`Sticky bar: ${path}`, 'Shift+Tab reached no control outside the bar, so nothing was checked');
      } else if (offenders.length === 0) {
        ok(
          `Sticky bar: ${path} — ${stops} stop(s) walked backwards, none behind the bar`,
          `bar ${barHeight}px, scroll-padding ${padding}`,
        );
      } else {
        bad(
          `Sticky bar: ${path}`,
          `${offenders.length} of ${stops} stop(s) were scrolled to underneath the sticky bar. The ` +
            `bar is ${barHeight}px here and the root's \`scroll-padding-block-start\` is ${padding} — ` +
            'see apps/web/src/styles/nav.css. ' +
            offenders
              .slice(0, 3)
              .map(
                (o) =>
                  `"${o.name}" top=${o.top}, bar ends at ${o.barBottom} ` +
                  `(${(o.barBottom - o.top).toFixed(1)}px of a ${o.height}px control behind it)`,
              )
              .join('; '),
        );
      }
    }
  } finally {
    await page.send('Emulation.clearDeviceMetricsOverride');
  }
}

/**
 * Default motion on purpose: Chrome's smooth focus scroll ignores a control's scroll margin, so only this
 * mode shows a field parked under the spot editor's sticky glance.
 */
const SPOT_GLANCE_CELLS = [
  { width: 1024, textScale: 1 },
  { width: 1440, textScale: 1 },
  { width: 768, textScale: 2 },
];

const EDGES = { header: '.prl-shell__header', glance: '.prl-spot-editor__glance' };

/** Shift+Tab from each opponent's Stack back to its Name, which starts just under the header or the strip. */
async function auditSpotGlanceOcclusion(page) {
  section(
    `Spot editor — a Shift+Tabbed field clears the sticky glance  ${DIM}default motion, 640 tall${RESET}`,
  );
  await page.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
  });
  try {
    for (const { width, textScale } of SPOT_GLANCE_CELLS) {
      const cell = `${width}x640${textScale === 1 ? '' : ` at ${textScale * 100}% text`}`;
      await page.send('Emulation.setDeviceMetricsOverride', {
        width,
        height: 640,
        deviceScaleFactor: 1,
        mobile: false,
      });
      // Real font scaling, as the layout gate does: an inline root size would leave em queries at 16px.
      await page.send('Page.setFontSizes', {
        fontSizes: { standard: 16 * textScale, fixed: 13 * textScale },
      });
      await page.goto(`${WEB_ORIGIN}/lab/spots/edit?from=fl-same-cards-under-the-gun`);
      // Until the figures are in, the strip is a row shorter than the one the padding must clear.
      let setup = null;
      for (let wait = 0; wait < 100; wait += 1) {
        setup = await page.evaluate(
          `(() => ({
            behavior: getComputedStyle(document.documentElement).scrollBehavior,
            seats: document.querySelectorAll('.prl-spot-editor__opponent').length,
            ready: document.querySelector('.prl-spot-editor__glance [data-state="ready"]') !== null,
          }))()`,
        );
        if (setup.seats > 0 && setup.ready) break;
        await delay(100);
      }
      await delay(200);
      // Under reduced motion this journey passes on the broken stylesheet, so it refuses to run there.
      if (setup.behavior !== 'smooth' || setup.seats === 0 || !setup.ready) {
        bad(`Spot glance: ${cell}`, `nothing to prove: ${JSON.stringify(setup)}`);
        continue;
      }
      const offenders = [];
      const skipped = [];
      let stops = 0;
      for (let seat = 0; seat < setup.seats; seat += 1) {
        for (const under of Object.keys(EDGES)) {
          const placed = await page.evaluate(
            `(() => {
              const [name, stack] = document.querySelectorAll('.prl-spot-editor__opponent')[${seat}]
                .querySelectorAll('input');
              const edge = document.querySelector(${JSON.stringify(EDGES[under])});
              const top = edge.getBoundingClientRect().bottom - 18;
              const by = name.getBoundingClientRect().top - top;
              window.scrollTo({ top: window.scrollY + by, behavior: 'instant' });
              stack.focus({ preventScroll: true });
              window.__prlName = name;
              return document.activeElement === stack;
            })()`,
          );
          if (placed !== true) {
            skipped.push(`opponent ${seat + 1} from under the ${under}: Stack did not take focus`);
            continue;
          }
          await delay(100);
          await page.press('Tab', { shift: true });
          // A smooth scroll runs for a few hundred ms; three equal reads 100ms apart is settled.
          let last = Number.NaN;
          for (let read = 0, same = 0; read < 60 && same < 3; read += 1) {
            await delay(100);
            const y = await page.evaluate('window.scrollY');
            same = y === last ? same + 1 : 0;
            last = y;
          }
          const stop = await page.evaluate(
            `(() => {
              const field = document.activeElement;
              const strip = document.querySelector('.prl-spot-editor__glance').getBoundingClientRect();
              const box = field.getBoundingClientRect();
              return {
                onName: field === window.__prlName,
                label:
                  field.labels?.[0]?.textContent ||
                  field.getAttribute('aria-label') ||
                  '<' + field.tagName.toLowerCase() + ' class="' + field.className + '">',
                top: Math.round(box.top),
                bottom: Math.round(box.bottom),
                stripBottom: Math.round(strip.bottom),
                viewportBottom: innerHeight,
              };
            })()`,
          );
          if (!stop.onName) {
            skipped.push(`opponent ${seat + 1} from under the ${under}: Shift+Tab landed on ${stop.label}`);
            continue;
          }
          stops += 1;
          // Too much padding scrolls the field off the bottom instead, which hides it just the same.
          if (stop.top < stop.stripBottom || stop.bottom > stop.viewportBottom) {
            offenders.push({ seat: seat + 1, under, ...stop });
          }
        }
      }
      const expected = setup.seats * Object.keys(EDGES).length;
      if (stops !== expected) {
        bad(
          `Spot glance: ${cell}`,
          `${stops} of ${expected} seat and edge pairs were checked; skipped ${skipped.join('; ')}`,
        );
      }
      if (offenders.length > 0) {
        bad(
          `Spot glance: ${cell}`,
          `${offenders.length} of ${stops} Name field(s) landed outside the band between the sticky glance ` +
            'and the bottom of the viewport (see `:root:has(.prl-spot-editor__glance)` in ' +
            'apps/web/src/styles/spot-editor.css): ' +
            offenders
              .slice(0, 3)
              .map(
                (o) =>
                  `opponent ${o.seat} from under the ${o.under}: top ${o.top}, bottom ${o.bottom}, ` +
                  `strip ends ${o.stripBottom}, viewport ends ${o.viewportBottom}`,
              )
              .join('; '),
        );
      } else if (stops === expected) {
        ok(`Spot glance: ${cell} — all ${stops} Name fields Shift+Tabbed to, between the strip and the fold`);
      }
    }
  } finally {
    await page.send('Page.setFontSizes', { fontSizes: { standard: 16, fixed: 13 } });
    await page.send('Emulation.setEmulatedMedia', { features: [] });
    await page.send('Emulation.clearDeviceMetricsOverride');
  }
}

/**
 * A second row can hide scrolled-to controls under the header. Use a six-figure balance because
 * the default 1,000 fit at 860px even when a wider balance wrapped.
 */
async function auditBarHoldsOneRow(page) {
  section(`Wide viewport — the bar holds one row  ${DIM}860 to 1440, balance 999,999${RESET}`);
  const widths = [860, 900, 960, 1024, 1280, 1440];
  const wrapped = [];
  try {
    for (const width of widths) {
      await page.send('Emulation.setDeviceMetricsOverride', {
        width,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await page.goto(`${WEB_ORIGIN}/lab`);
      const bar = await page.evaluate(
        `(async () => {
          const header = document.querySelector('.prl-shell__header');
          // The balance can arrive after load if the session read is still in flight.
          for (let i = 0; i < 30 && !header?.querySelector('.prl-units__figure'); i += 1) {
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          const figure = header?.querySelector('.prl-units__figure');
          const tour = header?.querySelector('.prl-shell__header-tools > .prl-tour-button');
          if (!header || !figure || !tour) return null;
          figure.textContent = '999,999';
          const ruler = document.createElement('div');
          ruler.style.position = 'absolute';
          ruler.style.blockSize = 'var(--prl-pillbar-row-h)';
          document.body.append(ruler);
          const oneRowHeight = ruler.getBoundingClientRect().height;
          ruler.remove();
          return {
            height: Math.round(header.getBoundingClientRect().height),
            oneRowHeight: Math.round(oneRowHeight),
            tour: tour.getBoundingClientRect().width,
          };
        })()`,
      );
      if (bar === null) {
        bad(`Bar row: ${width}px`, 'no header, units figure or "How to use" button to measure');
        return;
      }
      if (bar.tour < 44) wrapped.push(`${width}px: "How to use" is ${bar.tour}px wide, not shown`);
      if (bar.height > bar.oneRowHeight)
        wrapped.push(`${width}px: bar ${bar.height}px, one-row budget ${bar.oneRowHeight}px`);
    }
    if (wrapped.length === 0) ok(`The bar holds one row at ${widths.join(', ')}px with a six-figure balance`);
    else bad('Bar row', `the bar exceeds its one-row budget: ${wrapped.join('; ')}`);
  } finally {
    await page.send('Emulation.clearDeviceMetricsOverride');
  }
}

/**
 * Descendants of a closed `<details>` cannot take focus, but Chrome still reports a box for them
 * under `content-visibility: hidden`, so a centre-point tap would call them covered. The summary
 * can take focus, so it stays in the set.
 */
export function insideClosedDetails(element) {
  return element.closest('details:not([open]) > :not(summary)') !== null;
}

/**
 * Below 600px the Coach's closed sheet is a fixed 4rem strip. At 360x780 "Deal me in" rested at y 705
 * to 749 under a strip starting at 716, so a tap on it opened the Coach. Scroll padding cannot help a
 * control that is already in the first viewport. `elementFromPoint` checks what a tap hits, at both
 * ends of the page, and the decision fixture proves the strip is still there when it has a table.
 */
async function auditCoachPeekOcclusion(page) {
  const VIEWPORTS = [
    [360, 780],
    [390, 844],
  ];
  const PAGES = [
    { path: '/play', state: 'idle', needs: 'Deal me in' },
    { path: '/play?state=error', state: 'error', needs: null },
    { path: '/play?state=decision', state: 'ready', needs: null },
  ];
  const FOCUSABLE =
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), ' +
    'textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
  try {
    for (const [width, height] of VIEWPORTS) {
      section(
        `Narrow viewport — nothing on /play rests under the Coach peek  ${DIM}${width}x${height}${RESET}`,
      );
      await page.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 2,
        mobile: true,
      });
      for (const { path, state, needs } of PAGES) {
        const label = `Coach peek: ${path} at ${width}x${height}`;
        await page.goto(`${WEB_ORIGIN}${path}`);
        const probe = (end) =>
          page.evaluate(
            `(() => {
              const insideClosedDetails = ${String(insideClosedDetails)};
              const root = document.documentElement;
              root.style.scrollBehavior = 'auto';
              window.scrollTo(0, ${end ? 'root.scrollHeight' : '0'});
              const handle = document.querySelector('.prl-play__handle');
              const hb = handle?.getBoundingClientRect();
              const handleHit =
                hb !== undefined && hb.height > 0 &&
                handle.contains(document.elementFromPoint(hb.left + hb.width / 2, hb.top + hb.height / 2));
              const controls = [...document.querySelectorAll('main :is(${FOCUSABLE})')]
                .filter(
                  (element) =>
                    element.closest('.prl-play__coach') === null && !insideClosedDetails(element),
                )
                .map((element) => ({ element, box: element.getBoundingClientRect() }))
                // A centre past the viewport's edge is not on screen to tap.
                .filter(({ box }) => {
                  const y = box.top + box.height / 2;
                  return box.width >= 4 && box.height >= 4 && y > 0 && y < innerHeight;
                });
              const covered = controls
                .map(({ element, box }) => ({
                  name: (element.textContent || element.getAttribute('aria-label') || '').trim().slice(0, 44),
                  top: Math.round(box.top),
                  bottom: Math.round(box.bottom),
                  hit: document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2),
                  element,
                }))
                .filter((c) => !c.element.contains(c.hit))
                .map(({ name, top, bottom, hit }) => ({ name, top, bottom, hit: hit?.getAttribute('class') || hit?.tagName }));
              const note = document.querySelector('.prl-play__coach[data-open="false"] .prl-play__handle-note');
              const nb = note?.getBoundingClientRect();
              const noteCut =
                nb !== undefined && getComputedStyle(note).visibility !== 'hidden' &&
                nb.top < innerHeight && nb.bottom > innerHeight;
              return {
                state: document.querySelector('.prl-play__stage')?.dataset.state ?? null,
                names: controls.map(({ element }) => (element.textContent ?? '').trim()),
                handleHit,
                noteCut,
                covered,
              };
            })()`,
          );
        const top = await probe(false);
        const end = await probe(true);
        if (top.state !== state) {
          bad(label, `expected the stage in state "${state}", found "${top.state}", so this checked nothing`);
          continue;
        }
        if (top.names.length === 0 || (needs !== null && !top.names.includes(needs))) {
          bad(
            label,
            `no ${needs === null ? 'control' : `"${needs}"`} was on screen to tap, so nothing was checked`,
          );
          continue;
        }
        if (state === 'ready' && !top.handleHit) {
          bad(label, 'the Coach peek is missing or covered while the table has a decision to price');
          continue;
        }
        if (top.noteCut) {
          bad(label, 'the closed sheet shows a cut-off sliver of its caveat line at the viewport edge');
          continue;
        }
        const covered = [...top.covered, ...end.covered];
        if (covered.length === 0) {
          ok(`${label} — ${top.names.length} control(s) on screen, each takes a tap at its centre`);
        } else {
          bad(
            label,
            covered
              .slice(0, 3)
              .map((c) => `"${c.name}" at y ${c.top}-${c.bottom}: a tap at its centre lands on ${c.hit}`)
              .join('; '),
          );
        }
      }
    }
  } finally {
    await page.send('Emulation.clearDeviceMetricsOverride');
  }
}

export function centreMarkerSource(marker) {
  return `(() => {
    const selected = document.querySelector('${marker}');
    if (selected === null) return { found: false, heading: document.querySelector('h1')?.textContent ?? null };
    selected.scrollIntoView({ block: 'center', behavior: 'instant' });
    selected.focus({ preventScroll: true });
    return { found: true };
  })()`;
}

export function timelineMarkerVerdict(snapshot, route) {
  if (snapshot.found) return null;
  return `${route} rendered no current timeline marker; the page shows "${snapshot.heading ?? '(no h1)'}"`;
}

async function auditReplayTimeline(page) {
  const route = WORTH_ROUTE;
  // Earlier journeys mint a guest session, and the API answers 404 for a hand that session does not
  // own, so the sample replay would render not-found. Host-only cookies of this host alone, because
  // --cdp-port may be a real profile; CDP cannot tell ports apart, so another app on this host loses its too.
  const host = new URL(WEB_ORIGIN).hostname;
  const { cookies } = await page.send('Network.getCookies', { urls: [WEB_ORIGIN] });
  for (const { name, domain, path } of cookies.filter((cookie) => cookie.domain === host)) {
    await page.send('Network.deleteCookies', { name, domain, path });
  }
  const markers = '.prl-timeline__marker';
  const marker = `${markers}[aria-current="step"]`;
  const active = () =>
    page.evaluate(`(() => {
      const selected = document.querySelector('${marker}');
      const box = selected?.getBoundingClientRect();
      const rail = document.querySelector('.prl-timeline');
      const railTop = rail.getBoundingClientRect().top + rail.clientTop;
      const railBottom = railTop + rail.clientHeight;
      const headerBottom = document.querySelector('.prl-shell__header').getBoundingClientRect().bottom;
      const uncovered = box !== undefined && [0.1, 0.5, 0.9].every((fraction) => {
        const hit = document.elementFromPoint(box.x + box.width * fraction, box.y + box.height / 2);
        return selected.contains(hit);
      });
      return {
        selected: selected?.textContent,
        step: [...rail.querySelectorAll('${markers}')].indexOf(selected) + 1,
        focused: selected !== null && document.activeElement === selected,
        focusName: document.activeElement.matches('button') ? document.activeElement.textContent.trim() : '',
        inView: box !== undefined && box.top >= headerBottom - 1 && box.bottom <= innerHeight + 1,
        inRail: box !== undefined && box.top >= railTop - 1 && box.bottom <= railBottom + 1,
        uncovered,
        headerBottom: Math.round(headerBottom),
        railTop: Math.round(railTop),
        railBottom: Math.round(railBottom),
        scroll: scrollY,
        top: Math.round(box?.top ?? -1),
        bottom: Math.round(box?.bottom ?? -1),
      };
    })()`);
  const centreMarker = async () => {
    const why = timelineMarkerVerdict(await page.evaluate(centreMarkerSource(marker)), route);
    if (why !== null) throw new Error(why);
  };
  const openWide = async (width, height) => {
    await page.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await page.goto(`${WEB_ORIGIN}${route}`);
    await page.evaluate("document.documentElement.style.scrollBehavior = 'auto'");
  };
  const focusMarker = () => page.evaluate(`document.querySelector('${marker}').focus()`);
  const stepPosition = (view) => `step ${view.step} at y=${view.top}–${view.bottom}`;

  const checkTransport = async (width, height) => {
    await openWide(width, height);
    const controls = '.prl-replay__transport .prl-replay__step-button';
    const stops = await page.evaluate(`[...document.querySelectorAll('${markers}')]
      .map((button, i) => button.matches('[data-viewer="true"], [data-terminal="true"]') ? i + 1 : 0)
      .filter(Boolean)`);
    const failures = [];
    const pressControl = async (name, expectedStep, expectedFocus, scrollTolerance = 0) => {
      const before = await active();
      await page.press('Enter');
      const after = await active();
      if (
        before.step === after.step ||
        after.step !== expectedStep ||
        !after.inRail ||
        Math.abs(after.scroll - before.scroll) > scrollTolerance ||
        !after.focusName.endsWith(expectedFocus)
      ) {
        failures.push(
          `${name} → ${stepPosition(after)} (expected step ${expectedStep}, rail y=${after.railTop}–` +
            `${after.railBottom}, scrollY ${before.scroll} → ${after.scroll}, focus "${after.focusName}")`,
        );
      }
    };
    const focusControl = (index) =>
      page.evaluate(`document.querySelectorAll('${controls}')[${index}].focus()`);
    const first = stops[0];
    const last = stops.at(-1);
    if (stops.length < 3 || (await active()).step !== first) {
      throw new Error('The sample hand must open at the first of several transport stops');
    }
    await focusControl(1);
    for (const step of stops.slice(1)) {
      await pressControl('Next decision', step, step === last ? 'Previous decision' : 'Next decision');
    }
    await focusControl(0);
    for (const step of stops.slice(0, -1).reverse()) {
      await pressControl('Previous decision', step, step === first ? 'Next decision' : 'Previous decision');
    }

    await focusMarker();
    for (let step = first; step < last - 3; step += 1) await page.press('ArrowRight');
    const beforeJump = await active();
    const nextOwn = stops.find((step) => step > beforeJump.step && step !== last);
    const jump = 'Next of your decisions';
    const hasJump = await page.evaluate(`(() => {
      const button = [...document.querySelectorAll('.prl-replay button')]
        .find((button) => button.textContent.trim() === '${jump}');
      button?.focus();
      document.querySelector('.prl-timeline').scrollTop = 0;
      return document.activeElement === button;
    })()`);
    // Replacing the bot panel rescues focus to the transport and can shift Chrome's scroll anchor by 3px.
    if (hasJump && nextOwn !== undefined) await pressControl(jump, nextOwn, 'Next decision', 4);
    else failures.push(`step ${beforeJump.step} has no forward jump to a reader decision`);

    const label = `${route} at ${width}x${height}: the timeline follows Previous, Next and the jump button`;
    if (failures.length === 0) ok(label);
    else bad(label, failures.join('; '));
  };

  const checkScrolledArrows = async (width, height, entry) => {
    await openWide(width, height);
    const label = `${route} at ${width}x${height}: arrow focus clears the sticky bars after ${entry}`;
    if (entry === 'Tab away and back') {
      await focusMarker();
      for (let i = 0; i < 6; i += 1) await page.press('ArrowRight');
      await page.press('Tab');
      await page.press('Tab', { shift: true });
    } else {
      const target = await page.evaluate(`(() => {
        window.scrollTo(0, 450);
        const header = document.querySelector('.prl-shell__header').getBoundingClientRect();
        const rail = document.querySelector('.prl-timeline').getBoundingClientRect();
        const top = Math.max(header.bottom, rail.top);
        const bottom = Math.min(innerHeight, rail.bottom);
        for (const button of document.querySelectorAll('${markers}')) {
          const box = button.getBoundingClientRect();
          if (box.top < top || box.bottom > bottom) continue;
          const x = box.left + box.width / 2;
          const y = box.top + box.height / 2;
          if (button.contains(document.elementFromPoint(x, y))) return { x, y };
        }
        return null;
      })()`);
      if (target === null) {
        bad(label, 'no visible timeline marker to click after scrolling');
        return;
      }
      const click = { ...target, button: 'left', clickCount: 1 };
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...click });
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...click });
    }
    await page.evaluate(settledPaintSource(width));
    const start = await active();
    if (!start.focused || !start.inView || !start.uncovered || start.step < 2 || start.scroll <= 0) {
      bad(
        label,
        `the sequence did not reach a visible focused marker in a scrolled window (y=${start.scroll})`,
      );
      return;
    }
    const obscured = [];
    for (let step = start.step - 1; step > 0; step -= 1) {
      await page.press('ArrowUp');
      const after = await active();
      if (after.step !== step || !after.focused || !after.inView || !after.inRail || !after.uncovered) {
        const hit = after.uncovered ? '' : '; marker obscured';
        obscured.push(
          `${stepPosition(after)} (expected ${step}, header ends at ${after.headerBottom}${hit})`,
        );
      }
    }
    if (obscured.length === 0) ok(label, `all ${start.step - 1} steps visible from scrollY ${start.scroll}`);
    else bad(label, obscured.join('; '));
  };

  const checkWorthRow = async (width, height) => {
    const label = `${route} at ${width}x${height}: "Go to it" is the stop after the stepper and opens its decision`;
    await openWide(width, height);
    const before = worthRowProblem(await page.evaluate(WORTH_STATE), false);
    if (before !== null) return bad(label, before);
    await page.evaluate(
      "[...document.querySelectorAll('.prl-replay__transport button:not([disabled])')].at(-1).focus()",
    );
    await page.press('Tab');
    const stop = await active();
    if (stop.focusName !== 'Go to it') return bad(label, `Tab went to "${stop.focusName}"`);
    await page.press('Enter');
    await page.evaluate(settledPaintSource(width));
    const after = await active();
    const problem = worthRowProblem(await page.evaluate(WORTH_STATE), true);
    if (problem !== null) return bad(label, problem);
    // The button unmounts as it is used, so the caret is handed to the stepper and the page stays put.
    if (!after.focusName.endsWith('decision') || after.scroll !== stop.scroll) {
      return bad(label, `focus "${after.focusName}", scrollY ${stop.scroll} → ${after.scroll}`);
    }
    await page.evaluate(REMOVE_WORTH_ROW);
    const gone = worthRowProblem(await page.evaluate(WORTH_STATE), true);
    if (gone === null) return bad(label, 'the control took the row away and the check still passed');
    ok(label, `control: ${gone}`);
  };

  /** The jump from a bot's short panel, with the timeline on screen under it for Chrome to anchor to. */
  const jumpFromBotStep = async (width, height, css) => {
    await openWide(width, height);
    return page.evaluate(`(async () => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(${JSON.stringify(css)});
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      const painted = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      document.querySelector('${markers}:not([data-viewer="true"], [data-terminal="true"])').click();
      await painted();
      const panel = document.querySelector('.prl-replay > .prl-panel');
      const band = document.querySelector('.prl-replay__transport-column');
      window.scrollBy(0, panel.getBoundingClientRect().top - band.offsetHeight - 90);
      await painted();
      const from = { y: scrollY, rail: document.querySelector('.prl-timeline').getBoundingClientRect().top };
      const jump = [...panel.querySelectorAll('button')].find((b) => b.textContent.includes('of your decisions'));
      jump.click();
      await painted();
      const top = document.querySelector('.prl-replay > .prl-coach').getBoundingClientRect().top;
      return { from, railSeen: from.rail < innerHeight, moved: Math.round(scrollY - from.y), top: Math.round(top) };
    })()`);
  };
  const checkJumpStaysPut = async (width, height) => {
    const label = `${route} at ${width}x${height}: a jump leaves the page where it was, on the analysis`;
    const kept = await jumpFromBotStep(width, height, '');
    const control = await jumpFromBotStep(width, height, '.prl-replay { overflow-anchor: auto; }');
    const detail = `moved ${kept.moved}px, analysis at y=${kept.top}; with scroll anchoring ${control.moved}px`;
    if (!kept.railSeen) bad(label, 'the timeline was not on screen, so nothing was there to anchor to');
    else if (kept.moved !== 0 || kept.top < 0 || kept.top > height / 2) bad(label, detail);
    else if (control.moved === 0) bad(label, 'the control put scroll anchoring back and nothing moved');
    else ok(label, detail);
  };

  // The ring (box plus scroll-margin) must sit inside the visual viewport and below the sticky step band.
  // With no step, the selected marker; with one, that step's marker, to ask whether a press must scroll to it.
  const revealed = (step) =>
    page.evaluate(`(() => {
      const selected = ${step === undefined ? `document.querySelector('${marker}')` : `document.querySelectorAll('${markers}')[${step - 1}]`};
      const box = selected.getBoundingClientRect();
      const style = getComputedStyle(selected);
      const margin = Number.parseFloat(style.scrollMarginBlockStart) || 0;
      const band = document.querySelector('.prl-replay__transport-column').getBoundingClientRect();
      const view = visualViewport;
      const top = Math.max(view.offsetTop, band.bottom);
      const bottom = view.offsetTop + view.height;
      const ringTop = box.top - margin;
      const ringBottom = box.bottom + (Number.parseFloat(style.scrollMarginBlockEnd) || 0);
      return {
        margin,
        scale: view.scale,
        clear: ringTop >= top - 0.5 && ringBottom <= bottom + 0.5,
        at: 'ring y=' + Math.round(ringTop) + '–' + Math.round(ringBottom) +
          ', clear ' + Math.round(top) + '–' + Math.round(bottom),
        moved: scrollY + view.offsetTop,
      };
    })()`);
  const checkStackedArrows = async (width, height, scale, count) => {
    await page.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await page.goto(`${WEB_ORIGIN}${route}`);
    await page.evaluate("document.documentElement.style.scrollBehavior = 'auto'");
    await centreMarker();
    await page.press('Home');
    await page.evaluate(settledPaintSource(width));
    // Pinch zoom is a page scale. The first marker starts just below the band, inside the zoomed view.
    if (scale !== 1) {
      await page.evaluate(`(() => {
        const band = document.querySelector('.prl-replay__transport-column').getBoundingClientRect();
        const top = document.querySelector('${marker}').getBoundingClientRect().top;
        window.scrollBy({ top: top - band.bottom - 48, behavior: 'instant' });
      })()`);
      await page.send('Emulation.setPageScaleFactor', { pageScaleFactor: scale });
    }
    const label = `${route} at ${width}x${height}, scale ${scale}: arrows keep all ${count} markers in view`;
    const start = await revealed();
    if (start.scale !== scale || start.margin <= 0 || !start.clear) {
      bad(label, `the sweep did not start at scale ${scale} with a visible ringed marker (${start.at})`);
      return;
    }
    const hidden = [];
    const reveals = { forward: 0, back: 0 };
    const sweep = async (key, direction, steps) => {
      for (const step of steps) {
        // Scroll anchoring moves the page on most presses, so a reveal counts only where one was needed.
        if (!(await revealed(step)).clear) reveals[direction] += 1;
        await page.press(key);
        await page.evaluate(settledPaintSource(width));
        const view = await active();
        const after = await revealed();
        if (view.step !== step || !view.focused || !view.uncovered || !after.clear) {
          hidden.push(`${direction} ${view.step} (expected ${step}, ${after.at})`);
        }
      }
    };
    await sweep(
      'ArrowRight',
      'forward',
      Array.from({ length: count - 1 }, (_, i) => i + 2),
    );
    await sweep(
      'ArrowLeft',
      'back',
      Array.from({ length: count - 1 }, (_, i) => count - 1 - i),
    );
    // A sweep that never had to scroll proves nothing about the reveal.
    if (reveals.forward === 0 || reveals.back === 0) {
      hidden.push(`no reveal was needed (forward ${reveals.forward}, back ${reveals.back})`);
    }
    if (scale !== 1) await page.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    if (hidden.length === 0) ok(label, `reveals forward ${reveals.forward}, back ${reveals.back}`);
    else bad(label, `clipped, covered or unfocused steps: ${hidden.join('; ')}`);
  };

  try {
    await page.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await page.goto(`${WEB_ORIGIN}${route}`);
    await page.evaluate("document.documentElement.style.scrollBehavior = 'auto'");
    await centreMarker();
    const initial = await active();
    await page.press('ArrowRight');
    await page.evaluate(settledPaintSource(390));
    if ((await active()).selected === initial.selected) {
      throw new Error('ArrowRight did not advance the fixture timeline');
    }
    for (const key of ['Enter', 'Space']) {
      await centreMarker();
      const before = await active();
      await page.press(key);
      const after = await active();
      const label = `${route} at 390x844: ${key} on the current marker`;
      const detail = `scrollY ${before.scroll} → ${after.scroll}, focus y=${after.top}–${after.bottom}`;
      if (
        before.focused &&
        before.inView &&
        after.focused &&
        after.inView &&
        before.scroll === after.scroll &&
        before.selected === after.selected
      ) {
        ok(label, detail);
      } else {
        bad(label, detail);
      }
    }

    const count = await page.evaluate("document.querySelectorAll('.prl-timeline__marker').length");
    for (const [width, height, scale] of [
      [360, 640, 1],
      [390, 844, 1],
      [390, 844, 2],
    ]) {
      await checkStackedArrows(width, height, scale, count);
    }

    for (const [width, height] of [
      [390, 844],
      [1280, 900],
    ]) {
      await checkWorthRow(width, height);
    }
    await checkJumpStaysPut(390, 844);

    for (const [width, height] of [
      [1440, 900],
      [1280, 720],
      [834, 1112],
    ]) {
      await openWide(width, height);
      const workspace = () =>
        page.evaluate(`(() => {
          const rect = (selector) => document.querySelector(selector)?.getBoundingClientRect();
          const header = rect('.prl-shell__header');
          const rail = rect('.prl-timeline');
          const hero = rect('.prl-seat--self');
          const acting = rect('.prl-seat--to-act');
          const transport = rect('.prl-replay__transport');
          const step = rect('${marker}');
          const visible = (box) => box && box.top >= header.bottom - 1 && box.bottom <= innerHeight + 1;
          return {
            fits: visible(hero) && (!acting || visible(acting)) && visible(transport) &&
              visible(step) && step.top >= rail.top && step.bottom <= rail.bottom,
            y: scrollY,
            heroBottom: Math.round(hero?.bottom ?? -1),
          };
        })()`);
      const opening = await workspace();
      await focusMarker();
      await page.press('Home');
      const start = await active();
      const broken = [];
      if (!opening.fits) broken.push(`opening seat bottom ${opening.heroBottom}`);
      for (let i = 0; i < count; i += 1) {
        const selected = await active();
        const view = await workspace();
        if (!view.fits || !selected.focused || view.y !== start.scroll) {
          broken.push(`step ${i + 1} (seat bottom ${view.heroBottom}, scrollY ${view.y})`);
        }
        if (i + 1 < count) {
          await page.press('ArrowRight');
          if ((await active()).selected === selected.selected) {
            throw new Error(`ArrowRight did not advance past step ${i + 1} at ${width}x${height}`);
          }
        }
      }
      const layout = `${route} at ${width}x${height}: table and timeline in view on all ${count} steps`;
      if (broken.length === 0) ok(layout);
      else bad(layout, broken.join(', '));
      await checkTransport(width, height);
    }
    await checkScrolledArrows(1280, 720, 'Tab away and back');
    await withReducedMotion(page, () => checkScrolledArrows(1024, 768, 'Tab away and back'));
    await checkScrolledArrows(1440, 900, 'scroll and click');
    await checkScrolledArrows(834, 1112, 'scroll and click');
  } finally {
    await page.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    await page.send('Emulation.clearDeviceMetricsOverride');
  }
}

/** The open sheet leaves the decision band available both at the top and at the first call. */
async function auditCoachSheetOpen(page) {
  const VIEWPORTS = [
    [360, 780],
    [390, 844],
  ];
  try {
    for (const [width, height] of VIEWPORTS) {
      section(
        `Narrow viewport — the open Coach leaves the decision in view  ${DIM}${width}x${height}${RESET}`,
      );
      await page.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 2,
        mobile: true,
      });
      for (const [where, priceAt] of [
        ['held', null],
        ['first call', height - 307],
      ]) {
        const label = `Coach sheet: ${where} at ${width}x${height}`;
        await page.goto(`${WEB_ORIGIN}/play?state=decision`);
        await page.evaluate(
          `(() => {
            document.documentElement.style.scrollBehavior = 'auto';
            // Headless Chrome stopped producing frames after a reload, and the slide stayed at its start.
            document.querySelector('.prl-play__coach').style.transition = 'none';
            const price = document.querySelector('.prl-action-bar__price');
            const top = ${priceAt ?? 'parseFloat(getComputedStyle(document.documentElement).scrollPaddingBlockStart)'};
            window.scrollBy(0, price.getBoundingClientRect().top - top);
            document.querySelector('.prl-play__handle').focus();
          })()`,
        );
        await page.press('Enter');
        await delay(600);
        const open = await page.evaluate(
          `(() => {
            const sheet = document.querySelector('.prl-play__coach');
            const head = sheet.querySelector('.prl-suggestion__head');
            const hit = (element) => {
              const box = element.getBoundingClientRect();
              const y = box.top + box.height / 2;
              return y > 0 && y < innerHeight && element.contains(document.elementFromPoint(box.left + box.width / 2, y));
            };
            const needed = [
              ...[...document.querySelectorAll('.prl-action-bar__actions button:not([disabled])')].map((b) => [b.textContent.trim().slice(0, 20), b]),
              ['the price', document.querySelector('.prl-action-bar__price')],
              ['the clock', document.querySelector('.prl-hand-glance .prl-turn-timer')],
              ...[...document.querySelectorAll('.prl-hand-glance .prl-card')].map((c, i) => ['card ' + (i + 1), c]),
            ].filter(([, element]) => element !== null);
            return {
              open: sheet.dataset.open === 'true',
              headBottom: head === null ? null : Math.round(head.getBoundingClientRect().bottom - sheet.getBoundingClientRect().top),
              sheetHeight: sheet.clientHeight,
              needed: needed.length,
              hidden: needed.filter(([, element]) => !hit(element)).map(([name]) => name),
            };
          })()`,
        );
        if (!open.open || open.headBottom === null || open.needed < 6) {
          bad(
            label,
            `the sheet did not open over a priced decision (${JSON.stringify(open)}), so nothing was checked`,
          );
          continue;
        }
        if (open.headBottom <= open.sheetHeight) {
          ok(`${label}: the reading ends ${open.headBottom}px into a ${open.sheetHeight}px sheet`);
        } else {
          bad(
            label,
            `the reading ends ${open.headBottom}px into a ${open.sheetHeight}px sheet, below its first screen`,
          );
        }
        if (open.hidden.length === 0) ok(`${label}: ${open.needed} controls and figures still take a tap`);
        else bad(label, `under the open sheet: ${open.hidden.join(', ')}`);

        // Close from a disclosure deep in the report to check that focus returns to the handle.
        await page.evaluate(
          `(() => {
            const sheet = document.querySelector('.prl-play__coach');
            [...sheet.querySelectorAll('summary')].at(-1).focus({ preventScroll: true });
            sheet.scrollTop = sheet.scrollHeight;
          })()`,
        );
        await page.press('Escape');
        await delay(400);
        const closed = await page.evaluate(
          `(() => {
            const handle = document.querySelector('.prl-play__handle');
            const box = handle.getBoundingClientRect();
            const y = box.top + box.height / 2;
            return {
              open: document.querySelector('.prl-play__coach').dataset.open,
              onHandle: document.activeElement === handle,
              shown: y > 0 && y < innerHeight && handle.contains(document.elementFromPoint(box.left + box.width / 2, y)),
            };
          })()`,
        );
        if (closed.open === 'false' && closed.onHandle && closed.shown)
          ok(`${label}: Escape closes it, focus back on the handle, and the handle is what the peek shows`);
        else
          bad(
            label,
            `after Escape the sheet is open=${closed.open}, focus on the handle ${closed.onHandle}, ` +
              `handle on screen ${closed.shown}`,
          );
      }
    }
    // A phone held sideways is under 600px wide too, and a sheet sized for a tall screen came out negative.
    section(`Narrow viewport — the open Coach in landscape  ${DIM}568x320${RESET}`);
    await page.send('Emulation.setDeviceMetricsOverride', {
      width: 568,
      height: 320,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await page.goto(`${WEB_ORIGIN}/play?state=decision`);
    await page.evaluate(
      `(() => {
        document.querySelector('.prl-play__coach').style.transition = 'none';
        document.querySelector('.prl-play__handle').focus();
      })()`,
    );
    await page.press('Enter');
    await delay(600);
    const sideways = await page.evaluate(
      `(() => {
        const sheet = document.querySelector('.prl-play__coach');
        return { open: sheet.dataset.open === 'true', height: sheet.clientHeight };
      })()`,
    );
    if (!sideways.open) bad('Coach sheet: 568x320', 'the sheet did not open, so nothing was checked');
    else if (sideways.height >= 320 * 0.4)
      ok(`Coach sheet: 568x320: the open sheet is ${sideways.height}px of a 320px screen`);
    else
      bad(
        'Coach sheet: 568x320',
        `the open sheet is ${sideways.height}px of a 320px screen, too small to read`,
      );
  } finally {
    await page.send('Emulation.clearDeviceMetricsOverride');
  }
}

/**
 * After the table, the session can delete its account. Each step unmounts the control that was pressed,
 * so focus must be placed. The journey opens the warning and backs out; it never types the phrase.
 */
async function auditAccountDeletionFocus(page) {
  section(`Account deletion keeps focus  ${DIM}/record${RESET}`);
  await page.goto(`${WEB_ORIGIN}/record`);
  await resetFocus(page);
  let reached = false;
  for (let step = 0; step < 80 && !reached; step += 1) {
    await page.press('Tab');
    reached = (await page.evaluate(DESCRIBE_ACTIVE)).name === 'Delete my account';
  }
  if (!reached) {
    unproven(
      'Account deletion',
      'no "Delete my account" control to reach; the session from the table is missing',
    );
    return;
  }
  await page.press('Enter');
  await delay(250);
  const field = await page.evaluate(
    `document.activeElement?.labels?.[0]?.textContent ?? document.activeElement?.tagName ?? 'body'`,
  );
  if (/^To confirm, type /u.test(field))
    ok('Account deletion: opening the warning focuses the confirm field');
  else bad('Account deletion', `opening the warning left focus on ${field}, so the warning is not announced`);

  let back = false;
  for (let step = 0; step < 6 && !back; step += 1) {
    await page.press('Tab');
    back = (await page.evaluate(DESCRIBE_ACTIVE)).name === 'Keep my account';
  }
  if (!back) {
    bad('Account deletion', 'could not reach "Keep my account" by keyboard from the confirm field');
    return;
  }
  await page.press('Enter');
  await delay(250);
  const opener = (await page.evaluate(DESCRIBE_ACTIVE)).name;
  if (opener === 'Delete my account') ok('Account deletion: keeping the account returns focus to the opener');
  else bad('Account deletion', `keeping the account left focus on "${opener || 'body'}"`);
}

/**
 * The quiz keeps its place in `?question=N`, and Back to an entry a fragment link added must show that
 * entry's place. Focus on a control of the question that leaves goes to the new heading; elsewhere it stays.
 */
async function auditQuizBackPlace(page) {
  const path = '/learn/hand-flow';
  section(`Quiz place follows Back  ${DIM}${path}${RESET}`);
  const readQuiz = () =>
    page.evaluate(
      `(() => { const a = document.activeElement; return { place: document.querySelector('.prl-learn-quiz__position')?.textContent.trim() ?? '', query: location.search, heading: a?.classList.contains('prl-learn-quiz__heading') ?? false, inQuiz: a?.closest('.prl-learn-quiz') !== null && a !== null, tag: a === null || a === document.body ? 'body' : a.tagName }; })()`,
    );
  for (const focusInside of [true, false]) {
    const label = focusInside ? 'focus on an answer' : 'focus outside the quiz';
    await page.goto(`${WEB_ORIGIN}${path}`);
    await page.evaluate(`location.hash = 'main'`);
    for (let press = 0; press < 2; press += 1) {
      const focused = await page.evaluate(
        `(() => { const b = [...document.querySelectorAll('.prl-learn-quiz__nav button')].find((x) => /^Next question$/.test(x.textContent.trim())); if (b === undefined) return false; b.focus(); return true; })()`,
      );
      if (!focused) {
        bad('Quiz Back', `no "Next question" button on ${path}`);
        return;
      }
      await page.press('Enter');
      await delay(200);
    }
    const before = await readQuiz();
    if (!before.place.includes('03') || !before.query.includes('question=3')) {
      bad('Quiz Back', `two Next presses showed "${before.place}" at "${before.query}", not question 3`);
      return;
    }
    const placed = await page.evaluate(
      focusInside
        ? `(() => { const c = document.querySelector('.prl-learn-quiz__options input'); c?.focus(); return c !== null && document.activeElement === c; })()`
        : `(() => { const c = document.querySelector('header a'); c?.focus(); return c !== null && document.activeElement === c; })()`,
    );
    if (!placed) {
      bad('Quiz Back', `${label}: could not place focus before pressing Back`);
      return;
    }
    await page.evaluate('history.back()');
    await delay(500);
    const after = await readQuiz();
    if (!after.place.includes('01') || after.query.includes('question=')) {
      bad('Quiz Back', `${label}: Back showed "${after.place}" at "${after.query}", not question 1`);
    } else if (focusInside && !after.heading) {
      bad('Quiz Back', `${label}: Back left focus on ${after.tag}, not the new question's heading`);
    } else if (!focusInside && after.inQuiz) {
      bad('Quiz Back', `${label}: Back pulled focus into the quiz`);
    } else {
      ok(
        `Quiz Back (${label}): shows question 1, ${focusInside ? 'focus on its heading' : 'focus left alone'}`,
      );
    }
  }
}

async function auditLessonContents(page) {
  const path = '/learn/pot-odds';
  await page.send('Emulation.setDeviceMetricsOverride', {
    ...ROUTE_VIEWPORT,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.goto(`${WEB_ORIGIN}${path}`);
  const target = await page.evaluate(`(() => {
    const link = document.querySelectorAll('.prl-learn-contents__link')[1];
    if (!link || link.getAttribute('aria-current') === 'true') return null;
    link.focus();
    return document.activeElement === link ? link.hash : null;
  })()`);
  if (!target) {
    bad('Lesson contents', 'could not focus an inactive second entry');
    return;
  }
  await page.press('Enter');
  const current = `(() => {
    const links = document.querySelectorAll('.prl-learn-contents__link[aria-current="true"]');
    return links.length === 1 && links[0].hash === ${JSON.stringify(target)} &&
      location.hash === links[0].hash;
  })()`;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (await page.evaluate(current)) {
      ok(`Lesson contents: pressing Enter makes ${target} current`);
      return;
    }
    await delay(100);
  }
  bad('Lesson contents', `pressing Enter did not make ${target} the current entry`);
}

const RECORDING_LESSON = '/learn/pot-odds';
const READ_STATUS = '.prl-learn-read [role="status"]';
const QUIZ_RECORD_NOTE = '.prl-learn-quiz .prl-note:has(a[href="/record"])';

async function waitForLearnState(page, condition, description) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (await page.evaluate(condition)) return;
    await delay(100);
  }
  throw new Error(`timed out waiting for ${description}`);
}

async function focusLearnControl(page, selector) {
  const focused = await page.evaluate(`(() => {
    const control = document.querySelector(${JSON.stringify(selector)});
    if (!control || control.disabled) return false;
    control.focus();
    return document.activeElement === control;
  })()`);
  if (!focused) throw new Error(`could not focus ${selector}`);
}

async function auditLessonReadRecording(page, recorded) {
  const url = `${WEB_ORIGIN}${RECORDING_LESSON}?read-audit=${String(recorded)}`;
  await page.goto(url);
  await waitForLearnState(page, `location.href === ${JSON.stringify(url)}`, 'the lesson navigation');
  await focusLearnControl(page, '.prl-learn-read button');
  const next = await page.evaluate(`(() => {
    const note = document.querySelector(${JSON.stringify(READ_STATUS)});
    window.prlReadReceipt = null;
    const look = () => {
      if (!note.textContent.includes(${JSON.stringify(LESSON_READ_CONFIRMATION)})) return;
      window.prlReadReceipt = { focused: document.activeElement === note };
    };
    new MutationObserver(look).observe(note, { childList: true, subtree: true });
    note.addEventListener('focus', look);
    return document.querySelector('.prl-learn-read__skip')?.pathname ?? null;
  })()`);
  if (next === null) throw new Error('the unread lesson offers no plain link to the next one');
  await page.press('Enter');
  const note = `document.querySelector(${JSON.stringify(READ_STATUS)})`;
  if (recorded) {
    await waitForLearnState(page, `location.pathname === ${JSON.stringify(next)}`, 'the next lesson');
    // The receipt is on screen only until the next lesson commits, so it was noted as it appeared.
    const receipt = await page.evaluate('window.prlReadReceipt');
    if (receipt?.focused) ok('Lesson read: Enter records it, moves focus to the receipt, then goes on');
    else bad('Lesson read', `went on to ${next} with receipt ${JSON.stringify(receipt)}`);
  } else {
    await waitForLearnState(
      page,
      `${note}?.textContent.includes('Nothing was recorded')`,
      'the anonymous completion notice',
    );
    // Pressed again, because a button that is still drawn may do nothing.
    const sent = `performance.getEntriesByType('resource').filter((e) => e.name.includes('/lessons/')).length`;
    const before = await page.evaluate(sent);
    await focusLearnControl(page, '.prl-learn-read button');
    await page.press('Enter');
    await waitForLearnState(page, `${sent} > ${String(before)}`, 'a second request to record the lesson');
    const stayed = await page.evaluate(
      `location.pathname === ${JSON.stringify(RECORDING_LESSON)} && document.querySelector('.prl-learn-read__skip')?.pathname === ${JSON.stringify(next)}`,
    );
    if (stayed) ok('Lesson read: one that was not recorded stays put, can be pressed again, and keeps Next');
    else bad('Lesson read', 'left the lesson, or lost its Next link, though nothing was recorded');
  }
}

async function auditQuizReviewRecording(page) {
  const url = `${WEB_ORIGIN}${RECORDING_LESSON}?quiz-audit=recording`;
  await page.goto(url);
  await waitForLearnState(page, `location.href === ${JSON.stringify(url)}`, 'the quiz navigation');
  await focusLearnControl(page, '.prl-learn-quiz__options input[type=radio]');
  await page.press('Space');

  const verdict = 'document.querySelector(".prl-learn-quiz [role=status]")?.textContent';
  for (const receipt of ['Recorded on your record', 'Nothing was recorded']) {
    await focusLearnControl(page, '.prl-learn-quiz__check');
    await page.press('Enter');
    await waitForLearnState(page, `${verdict}?.includes(${JSON.stringify(receipt)})`, receipt);
  }

  await page.evaluate('window.prlAuditBeforeReload = true');
  const note = `document.querySelector(${JSON.stringify(QUIZ_RECORD_NOTE)})`;
  const step = '.prl-learn-quiz__nav button:last-of-type';
  for (let press = 0; press < 12; press += 1) {
    if (await page.evaluate(`Boolean(${note})`)) break;
    await focusLearnControl(page, step);
    await page.press('Enter');
  }
  await waitForLearnState(page, `Boolean(${note})`, 'the quiz review and its record link');
  const confirmed = await page.evaluate(`/at least one answer.*was recorded/i.test(${note}.textContent)`);
  if (confirmed) {
    ok('Quiz review: a later unrecorded answer leaves the earlier recording confirmed');
  } else {
    bad('Quiz review', 'a later unrecorded answer erased the confirmation');
  }

  await page.send('Page.reload');
  await waitForLearnState(
    page,
    `window.prlAuditBeforeReload === undefined && Boolean(${note})`,
    'the quiz review after a reload',
  );
  if (await page.evaluate(String.raw`/\b(?:recorded|stored|confirmed)\b/i.test(${note}.textContent)`)) {
    bad('Quiz review on reload', 'claims to know whether an answer was recorded before the reload');
  } else {
    ok('Quiz review on reload: points to the record without claiming prior recording results');
  }
}

async function auditLearnRecording(page) {
  section(`Lesson and quiz recording  ${DIM}${RECORDING_LESSON}${RESET}`);
  let lessonRecorded = false;
  let attempts = 0;
  // The response controls drive both outcomes without writing progress on anyone's record.
  const stamp = '2026-08-19T11:00:00.000Z';
  const replies = new Map([
    [API_PATHS.session(), () => ({ user: null, csrfToken: 'keyboard-audit', protocolVersion: 1 })],
    [
      API_PATHS.lessonRead('pot-odds'),
      () => ({
        lessonId: 'pot-odds',
        completedAt: lessonRecorded ? stamp : null,
        lastViewedAt: stamp,
      }),
    ],
    [
      API_PATHS.quizAttempt('quiz-pot-odds'),
      () => ({
        correct: false,
        explanation: 'Keyboard audit response.',
        recorded: attempts++ === 0,
      }),
    ],
  ]);
  const off = page.on('Fetch.requestPaused', ({ requestId, request }) => {
    const reply = replies.get(new URL(request.url).pathname);
    page
      .send('Fetch.fulfillRequest', {
        requestId,
        responseCode: reply === undefined ? 404 : 200,
        responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
        body: Buffer.from(JSON.stringify(reply?.() ?? {})).toString('base64'),
      })
      .catch((error) => bad('Learn recording', `could not send the controlled reply: ${String(error)}`));
  });
  try {
    await page.send('Fetch.enable', {
      patterns: [...replies.keys()].map((path) => ({ urlPattern: `${WEB_ORIGIN}${path}` })),
    });
    for (const recorded of [false, true]) {
      lessonRecorded = recorded;
      try {
        await auditLessonReadRecording(page, recorded);
      } catch (error) {
        bad('Lesson read', String(error));
      }
    }
    await auditQuizReviewRecording(page);
  } finally {
    await page.send('Fetch.disable');
    off();
  }
}

/** Turbopack's worker entry, which every worker loads first; blocking it is a worker that cannot start. */
export const WORKER_ENTRY_PATTERN = '*turbopack-worker-*';

/** What is wrong with where the page's deferred figures were computed, or `null`. */
export function computedOnVerdict({ marks, pending }, expected) {
  if (pending > 0) return `${String(pending)} deferred figure(s) never arrived`;
  if (marks.length === 0) return 'no deferred figure carries data-computed, so nothing was checked';
  const off = marks.filter((mark) => mark !== expected);
  if (off.length > 0) {
    return `${String(off.length)} of ${String(marks.length)} deferred figure(s) computed on "${off.join('", "')}", not "${expected}"`;
  }
  return null;
}

/**
 * The main-thread fallback would hide a worker that never runs, so the figure must say it came from the
 * worker. The control blocks the worker's entry and must then see the fallback, or the check proves nothing.
 */
async function auditDeferredOnWorker(page) {
  const path = '/learn/hand-flow';
  section(`Deferred figure on the worker  ${DIM}${path}${RESET}`);
  const READ = `(() => ({ marks: [...document.querySelectorAll('[data-computed]')].map((e) => e.dataset.computed), pending: document.querySelectorAll('.prl-learn-calc__skeleton').length }))()`;
  const settle = async () => {
    // A preflop equity takes ~260 ms; 30 s leaves room for a loaded machine without timing anything.
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const state = await page.evaluate(READ).catch(() => null);
      if (state !== null && state.pending === 0 && state.marks.length > 0) return state;
      await delay(250);
    }
    return (await page.evaluate(READ).catch(() => null)) ?? { marks: [], pending: 0 };
  };

  await page.goto(`${WEB_ORIGIN}${path}`);
  const live = await settle();
  const problem = computedOnVerdict(live, 'worker');
  if (problem === null) ok(`Deferred figure: ${String(live.marks.length)} computed on the worker`);
  else bad('Deferred figure', problem);

  // `Fetch`, because `Network.setBlockedURLs` on the page does not reach a worker's script (Chrome 158).
  let refused = 0;
  const off = page.on('Fetch.requestPaused', ({ requestId }) => {
    refused += 1;
    page
      .send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })
      .catch((error) => bad('Deferred figure control', `could not refuse the worker: ${String(error)}`));
  });
  try {
    await page.send('Fetch.enable', { patterns: [{ urlPattern: WORKER_ENTRY_PATTERN }] });
    await page.goto(`${WEB_ORIGIN}${path}`);
    const dead = await settle();
    // The check above must fail on this page, and the page must still show the fallback's figure.
    const missed = computedOnVerdict(dead, 'worker');
    const fallback = computedOnVerdict(dead, 'here');
    if (refused === 0) bad('Deferred figure control', `no request matched ${WORKER_ENTRY_PATTERN}`);
    else if (missed === null)
      bad('Deferred figure control', 'the worker check passed with the worker refused');
    else if (fallback !== null) bad('Deferred figure control', `with the worker refused, ${fallback}`);
    else ok(`Deferred figure control: with the worker refused, the check fails (${missed})`);
  } finally {
    off();
    await page.send('Fetch.disable');
  }
}

/** "Show the reasoning" unmounts itself when pressed, so it must hand focus to the reasoning it revealed. */
async function auditQuizRevealFocus(page) {
  const path = '/learn/counting-outs';
  section(`Quiz reveal keeps focus  ${DIM}${path}${RESET}`);
  await page.goto(`${WEB_ORIGIN}${path}`);
  const focusButton = (pattern) =>
    page.evaluate(
      `(() => { const b = [...document.querySelectorAll('.prl-learn-quiz button')].find((x) => ${pattern}.test(x.textContent.trim())); if (b === undefined) return false; b.focus(); return document.activeElement === b; })()`,
    );
  let found = false;
  for (let step = 0; step < 12 && !found; step += 1) {
    found = await focusButton('/^Show the reasoning$/');
    if (found) break;
    if (!(await focusButton('/^Next question$/'))) break;
    await page.press('Enter');
    await delay(200);
  }
  if (!found) {
    bad('Quiz reveal', `no decision question with "Show the reasoning" in the quiz on ${path}`);
    return;
  }
  await page.press('Enter');
  await delay(300);
  const landed = await page.evaluate(
    `(() => { const a = document.activeElement; return { why: a?.classList.contains('prl-learn-quiz__explanation') ?? false, visible: a?.matches(':focus-visible') ?? false, tag: a === null || a === document.body ? 'body' : a.tagName }; })()`,
  );
  if (landed.why && landed.visible)
    ok('Quiz reveal: "Show the reasoning" moves visible focus to the reasoning');
  else if (landed.why)
    bad('Quiz reveal', 'focus reached the reasoning, but it does not match :focus-visible');
  else bad('Quiz reveal', `pressing "Show the reasoning" left focus on ${landed.tag}`);
}

/**
 * Sits down at a real table by keyboard with "Deal me in", then acts. The fixture route only proves the
 * controls answer keys, because `TableStage` sends nothing to a server. Without an API this warns.
 */
async function playOneHandByKeyboard(page) {
  section(`Private table, keyboard only  ${DIM}/play?profile=…${RESET}`);
  await page.goto(`${WEB_ORIGIN}/play?profile=adaptive-exploiter&difficulty=realistic`);

  const activateByLabel = async (pattern, { limit = 60 } = {}) => {
    await resetFocus(page);
    for (let step = 0; step < limit; step += 1) {
      await page.press('Tab');
      const active = await page.evaluate(DESCRIBE_ACTIVE);
      if (pattern.test(active.name)) {
        const enabled = await page.evaluate('document.activeElement?.disabled !== true');
        if (!enabled) return { found: true, activated: false, name: active.name };
        await page.press('Enter');
        return { found: true, activated: true, name: active.name };
      }
    }
    return { found: false, activated: false, name: '' };
  };

  const waitFor = async (expression, seconds) => {
    for (let attempt = 0; attempt < seconds * 4; attempt += 1) {
      await delay(250);
      if ((await page.evaluate(expression).catch(() => false)) === true) return true;
    }
    return false;
  };

  const opened = await activateByLabel(/^deal me in$/i);
  if (!opened.activated) {
    unproven('Private table', 'could not reach "Deal me in" by keyboard; is the API running?');
    return;
  }
  ok('Private table: "Deal me in" reached and activated by keyboard');

  const liveSocket = await waitFor(tableControlExpression(MANUAL_CONTROLS), 25);
  if (!liveSocket) {
    unproven('Private table', 'the socket did not go live within 25s; the rest of this journey is unproven');
    return;
  }
  ok('Private table: the socket went live');

  // The same matchers as the per-route check, so `\b` cannot creep back in a template literal.
  const ANY_ENABLED_ACTION = `(() => {
    ${MATCHER_SOURCE}
    return [...document.querySelectorAll('button')].some(
      (button) => prlIsAction(prlActionName(button)) && !button.disabled,
    );
  })()`;
  const NO_ENABLED_ACTION = `(() => {
    ${MATCHER_SOURCE}
    return [...document.querySelectorAll('button')].every(
      (button) => !prlIsAction(prlActionName(button)) || button.disabled,
    );
  })()`;

  const myTurn = await waitFor(ANY_ENABLED_ACTION, 45);
  if (!myTurn) {
    unproven('Private table', 'the hand never reached this seat within 45s');
    return;
  }
  ok('Private table: the hand reached this seat');

  const offered = (await page.evaluate(ACTION_CONTROLS)).actions;
  const unusable = offered.filter((action) => action.disabled || !action.tabbable);
  if (offered.length > 0 && unusable.length === 0) {
    ok(
      'Private table: every offered action is enabled and tabbable',
      offered.map((action) => action.name).join(' | '),
    );
  } else {
    bad(
      'Private table: actions',
      `unusable by keyboard: ${unusable.map((a) => a.name).join(', ') || 'none offered'}`,
    );
  }

  const sizer = await page.evaluate(
    `(() => {
      const slider = document.querySelector('input[type="range"]');
      if (slider === null) return null;
      const labelled = slider.id !== '' ? document.querySelector('label[for="' + CSS.escape(slider.id) + '"]') : null;
      return {
        name: (slider.getAttribute('aria-label') ?? labelled?.textContent ?? '').replace(/\\s+/g, ' ').trim(),
        min: slider.min,
        max: slider.max,
        describedBy: slider.getAttribute('aria-describedby') !== null,
        numberAlternative: document.querySelectorAll('input[type="number"]').length,
        presets: [...document.querySelectorAll('button')].filter((b) => /pot|all in/i.test(b.textContent ?? '')).length,
      };
    })()`,
  );
  if (sizer === null) {
    warn('Private table', 'no bet-size control on screen in this spot');
  } else {
    if (sizer.name !== '') ok('Private table: the size slider is named', `"${sizer.name}"`);
    else bad('Private table: slider', 'the bet-size slider has no accessible name');

    if (sizer.min !== '' && sizer.max !== '')
      ok('Private table: the slider declares its range', `${sizer.min}..${sizer.max}`);
    else bad('Private table: slider', 'the bet-size slider declares no min/max, so its range is unannounced');

    if (sizer.numberAlternative > 0 || sizer.presets > 0) {
      ok(
        'Private table: the slider has non-slider alternatives',
        `${sizer.numberAlternative} number input(s), ${sizer.presets} preset(s)`,
      );
    } else {
      bad('Private table: slider', 'the only way to choose a size is the slider itself');
    }

    const before = await page.evaluate(
      `(() => { const s = document.querySelector('input[type="range"]'); s.focus(); return s.value; })()`,
    );
    await page.press('ArrowRight');
    await page.press('ArrowRight');
    await page.press('ArrowUp');
    const after = await page.evaluate(`document.querySelector('input[type="range"]').value`);
    if (String(before) !== String(after))
      ok('Private table: the slider moves with the arrow keys', `${before} → ${after}`);
    else bad('Private table: slider', `did not move on ArrowRight/ArrowUp (${before}) — it is pointer-only`);

    await page.press('End');
    const atEnd = await page.evaluate(`document.querySelector('input[type="range"]').value`);
    if (atEnd === sizer.max) ok('Private table: End reaches the maximum size');
    else warn('Private table: slider', `End left the value at ${atEnd}, not ${sizer.max}`);
    await page.press('Home');
  }

  // Fold is legal in every spot and leaves no hand mid-street for the next run.
  const acted = await activateByLabel(/^fold/i);
  if (!acted.activated) {
    bad('Private table: actions', 'could not reach and activate Fold by keyboard');
    return;
  }
  const accepted = await waitFor(NO_ENABLED_ACTION, 20);
  if (accepted) ok('Private table: Fold, pressed with Enter, was accepted by the server');
  else bad('Private table: actions', 'Fold was activated by keyboard and the table did not move on');

  // Wait for the idle bar. A disabled in-flight button is blurred at once, and reading focus then
  // reported a focus loss that the component corrected a frame later.
  await waitFor(`document.querySelector('.prl-action-bar__idle') !== null`, 20);
  await delay(200);
  const survived = await page.evaluate(
    '(() => ({ isBody: document.activeElement === document.body || document.activeElement === null }))()',
  );
  if (!survived.isBody) ok('Private table: focus survived the table update the action caused');
  else warn('Private table', 'acting dropped focus to <body>; a keyboard user restarts from the top');

  await playManualStepsByKeyboard(activateByLabel, waitFor);
}

/** Short laptops and a phone on its side hid the board under the header at turn time (1366x650). */
export const TURN_VIEWPORTS = [
  [1366, 650],
  [1280, 720],
  [1440, 900],
  [844, 390],
  [667, 375],
  [390, 844],
];

/**
 * What the reader decides with, measured where the app's own follow left the page: a painted copy of
 * each hole and board card, the pot and every action button, below the header and inside the viewport.
 * Any copy counts, because a short window draws the cards in the band and a tall one on the felt.
 */
export const TURN_IN_VIEW = `(() => {
  ${MATCHER_SOURCE}
  const header = document.querySelector('.prl-shell__header');
  const top = Math.max(0, header?.getBoundingClientRect().bottom ?? 0);
  const seen = (element) => {
    const box = element.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) return false;
    if (box.top < top - 0.5 || box.bottom > innerHeight + 0.5) return false;
    if (box.left < -0.5 || box.right > innerWidth + 0.5) return false;
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit !== null && (hit === element || element.contains(hit));
  };
  const labels = (selector) => [...document.querySelectorAll(selector)].map((card) => card.getAttribute('aria-label'));
  const cards = [...document.querySelectorAll('.prl-card')];
  const hidden = (wanted) =>
    wanted.filter((label) => !cards.some((card) => card.getAttribute('aria-label') === label && seen(card)));
  const hole = labels('.prl-table__hero .prl-card');
  const board = labels('.prl-table__board .prl-card');
  const buttons = [...document.querySelectorAll('.prl-action-bar__actions button')].filter(
    (button) => prlIsAction(prlActionName(button)) && !button.disabled,
  );
  return {
    hole: hole.length,
    board: board.length,
    buttons: buttons.length,
    hidden: [
      ...hidden(hole),
      ...hidden(board),
      ...([...document.querySelectorAll('.prl-table__centre .prl-pot, .prl-action-bar__price')].some(seen)
        ? []
        : ['the pot']),
      ...buttons.filter((button) => !seen(button)).map((button) => prlActionName(button).split(',')[0]),
    ],
    headerBottom: Math.round(top),
    scrollY: Math.round(scrollY),
    rowTop: Math.round(document.querySelector('.prl-action-bar__actions')?.getBoundingClientRect().top ?? -1),
    pageHeight: document.documentElement.scrollHeight,
    focused: document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName ?? null,
  };
})()`;

const PRESS_IN_PAGE = (pattern) => `(() => {
  ${MATCHER_SOURCE}
  const button = [...document.querySelectorAll('button')].find(
    (candidate) => !candidate.disabled && ${pattern}.test(prlActionName(candidate)),
  );
  button?.click();
  return button !== undefined;
})()`;

/**
 * Folds at once and deals while the page's own end-of-hand scroll is starting or half done, then holds at
 * each turn until it has been measured. `moving` counts the turns that came during such a scroll.
 */
const QUICK_DEALER = `(() => {
  ${MATCHER_SOURCE}
  const find = (pattern) => [...document.querySelectorAll('.prl-play__decision button')].find(
    (candidate) => !candidate.disabled && pattern.test(prlActionName(candidate)));
  const quick = { turn: false, folding: false, dealAt: 0, deals: 0, gliding: false, moving: 0 };
  window.__prlQuick = quick;
  const scrollBy = window.scrollBy.bind(window);
  window.scrollBy = (options) => {
    quick.gliding = options?.behavior === 'smooth' && Math.abs(options.top) >= 1;
    scrollBy(options);
  };
  document.addEventListener('scrollend', () => { quick.gliding = false; });
  let wasGliding = false;
  window.__prlQuickTimer = setInterval(() => {
    // Read one tick late, because the turn's own follow starts a scroll in the frame that draws the turn.
    const midScroll = wasGliding;
    wasGliding = quick.gliding;
    if (quick.turn) return;
    const now = performance.now();
    const deal = find(${String(DEAL_CONTROL)});
    if (deal !== undefined) {
      if (quick.dealAt === 0) quick.dealAt = now + [0, 60, 120][quick.deals % 3];
      if (now < quick.dealAt) return;
      // The button outlives its press by a frame or two, and a second press deals nothing.
      quick.dealAt = now + 250;
      quick.deals += 1;
      quick.folding = false;
      deal.click();
      return;
    }
    const turn = [...document.querySelectorAll('.prl-action-bar__actions button')].some(
      (button) => prlIsAction(prlActionName(button)) && !button.disabled);
    if (!turn) return;
    if (quick.folding) {
      quick.dealAt = 0;
      find(/^fold/iu)?.click();
      return;
    }
    quick.turn = true;
    if (midScroll) quick.moving += 1;
  }, 15);
})()`;

const QUICK_TURNS = 14;
/** Measured 8 to 11 of 14 on an idle machine. */
const QUICK_TURNS_MID_SCROLL = 3;

/** A new turn that arrives during the last scroll must still end with everything on screen. */
export async function auditQuickDeals(page) {
  const [width, height] = [844, 390];
  const cell = `${width}x${height}`;
  section(`Quick folds and deals: each new turn on screen  ${DIM}${cell}${RESET}`);
  const until = async (expression, seconds) => {
    for (let attempt = 0; attempt < seconds * 10; attempt += 1) {
      if ((await page.evaluate(expression).catch(() => false)) === true) return true;
      await delay(100);
    }
    return false;
  };
  try {
    await page.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: true,
    });
    // A machine set to reduce motion would jump, and no turn could arrive during a scroll.
    await page.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
    });
    await page.goto(`${WEB_ORIGIN}/play?profile=adaptive-exploiter&difficulty=realistic`);
    const seated = `document.querySelector('.prl-action-bar__actions, .prl-play__decision button') !== null`;
    const start = PRESS_IN_PAGE('/^(?:deal me in|start a new match)$/iu');
    if (!(await until(`${start} || ${seated}`, 10))) {
      unproven(`Quick deals: ${cell}`, 'no "Deal me in" and no seated table; is the API running?');
      return;
    }
    await page.evaluate(QUICK_DEALER);
    const faults = [];
    let turns = 0;
    while (turns < QUICK_TURNS && (await until('window.__prlQuick.turn', 20))) {
      for (let read = 0, still = 0, last = Number.NaN; read < 40 && still < 4; read += 1) {
        await delay(110);
        const now = await page.evaluate('window.scrollY');
        still = now === last ? still + 1 : 0;
        last = now;
      }
      const seen = await page.evaluate(TURN_IN_VIEW);
      if (seen.buttons > 0) {
        turns += 1;
        if (seen.hidden.length > 0) faults.push(`${seen.hidden.join(', ')} at scrollY ${seen.scrollY}`);
      }
      await page.evaluate('Object.assign(window.__prlQuick, { turn: false, folding: true })');
    }
    const moving = await page.evaluate('window.__prlQuick.moving');
    if (turns < QUICK_TURNS) {
      bad(`Quick deals: ${cell}`, `only ${turns} of ${QUICK_TURNS} turns arrived, so too few were measured`);
    } else if (faults.length > 0) {
      bad(
        `Quick deals: ${cell}`,
        `${faults.length} of ${turns} turn(s) left something off screen: ${faults.slice(0, 3).join('; ')}`,
      );
    } else if (moving < QUICK_TURNS_MID_SCROLL) {
      bad(
        `Quick deals: ${cell}`,
        `only ${moving} of ${turns} turns arrived during a scroll, so too few tested the follow`,
      );
    } else {
      ok(`Quick deals: ${cell}, ${turns} turns, ${moving} during a scroll, everything on screen`);
    }
  } finally {
    await page.evaluate('clearInterval(window.__prlQuickTimer)').catch(() => undefined);
    await page.send('Emulation.setEmulatedMedia', { features: [] });
    await page.send('Emulation.clearDeviceMetricsOverride');
  }
}

/**
 * Plays heads-up hands by check or call, so they reach a flop, and measures every turn once the
 * follow scroll has settled. Buttons are pressed in the page, because a Tab walk or a real click
 * scrolls the page, and the rule is about where the app puts it.
 */
export async function auditTurnInView(page) {
  section(
    `Your turn — cards, board, pot and buttons on screen  ${DIM}${TURN_VIEWPORTS.length} sizes${RESET}`,
  );
  const waitFor = async (expression, seconds) => {
    for (let attempt = 0; attempt < seconds * 4; attempt += 1) {
      if ((await page.evaluate(expression).catch(() => false)) === true) return true;
      await delay(250);
    }
    return false;
  };
  const enabledAction = `(() => { ${MATCHER_SOURCE}
    return [...document.querySelectorAll('.prl-action-bar__actions button')].some(
      (button) => prlIsAction(prlActionName(button)) && !button.disabled);
  })()`;
  const enabledDeal = tableControlExpression([DEAL_CONTROL], { enabled: true });
  // The app parks the caret on its status line here. Dropped, the turn takes it, as after "Deal me in".
  const newMatch = `(${PRESS_IN_PAGE('/^(?:start a new match|close it and start with .*)$/iu')}
    && (document.activeElement?.blur(), true))`;
  const settled = async () => {
    let last = Number.NaN;
    for (let read = 0, still = 0; read < 40 && still < 4; read += 1) {
      await delay(150);
      const now = await page.evaluate('window.scrollY');
      still = now === last ? still + 1 : 0;
      last = now;
    }
  };

  try {
    for (const [width, height] of TURN_VIEWPORTS) {
      const cell = `${width}x${height}`;
      await page.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: width < 900,
      });
      await page.goto(`${WEB_ORIGIN}/play?profile=adaptive-exploiter&difficulty=realistic`);
      // The keyboard journey before this one can leave its match seated, with no "Deal me in".
      const opened = await page.evaluate(PRESS_IN_PAGE('/^deal me in$/iu'));
      if (!opened && !(await waitFor(`${enabledAction} || ${enabledDeal}`, 10))) {
        unproven(`Turn in view: ${cell}`, 'no "Deal me in" and no seated table; is the API running?');
        continue;
      }
      let turns = 0;
      let flopTurns = 0;
      const faults = [];
      for (let step = 0; step < 24 && flopTurns < 3; step += 1) {
        // A match one player has won offers only a new one, here or at the next size.
        if (!(await waitFor(`${enabledAction} || ${enabledDeal} || ${newMatch}`, 60))) break;
        if ((await page.evaluate(enabledAction)) !== true) {
          await page.evaluate(PRESS_IN_PAGE(String(DEAL_CONTROL)));
          await waitFor(`!${enabledDeal}`, 10);
          continue;
        }
        await settled();
        const first = await page.evaluate(TURN_IN_VIEW);
        let seen = first;
        // Measured again so a late follow is told apart from no follow; a recovered miss still warns.
        if (first.hidden.length > 0) {
          await delay(1000);
          await settled();
          seen = await page.evaluate(TURN_IN_VIEW);
          if (seen.hidden.length === 0) {
            warn(
              `Turn in view: ${cell}`,
              `${first.hidden.join(', ')} hidden until the page moved from scrollY ${first.scrollY} to ` +
                `${seen.scrollY} (row top ${first.rowTop}, page ${first.pageHeight}px, step ${step})`,
            );
          }
        }
        // The turn's start moves a dropped caret to the row, so Fold is the next stop. A caret the bar
        // handed back to the reader's own button stays there.
        const kept = /^(fold|check|call|bet|raise)/iu.test(seen.focused ?? '');
        if (!kept && seen.focused !== 'Your turn') {
          faults.push(`the turn started with focus on ${seen.focused}, not the "Your turn" group`);
        } else if (!kept) {
          await page.press('Tab');
          const next = await page.evaluate(DESCRIBE_ACTIVE);
          if (!/^fold/iu.test(next.name)) faults.push(`one Tab from the turn's group reached "${next.name}"`);
        }
        if (seen.hole === 0 || seen.buttons === 0) {
          faults.push(
            `a turn drew ${seen.hole} hole card(s) and ${seen.buttons} button(s), so nothing was measured`,
          );
        }
        turns += 1;
        if (seen.board >= 3) flopTurns += 1;
        if (seen.hidden.length > 0) {
          faults.push(
            `${seen.board} board card(s): ${seen.hidden.join(', ')} off screen or under the header ` +
              `(header bottom ${seen.headerBottom}, scrollY ${first.scrollY} then ${seen.scrollY}, ` +
              `row top ${seen.rowTop}, page ${seen.pageHeight}px, step ${step})`,
          );
        }
        const pressed =
          (await page.evaluate(PRESS_IN_PAGE('/^check(?![\\p{L}])/iu'))) ||
          (await page.evaluate(PRESS_IN_PAGE('/^call(?![\\p{L}])/iu')));
        if (!pressed) break;
        await waitFor(`!${enabledAction}`, 10);
      }
      if (flopTurns === 0) {
        bad(
          `Turn in view: ${cell}`,
          `${turns} turn(s) measured and none on the flop or later, so the board went unchecked`,
        );
      } else if (faults.length > 0) {
        bad(
          `Turn in view: ${cell}`,
          `${faults.length} of ${turns} turn(s) failed — ${faults.slice(0, 3).join('; ')}`,
        );
      } else {
        ok(`Turn in view: ${cell} — ${turns} turn(s), ${flopTurns} with a board, everything on screen`);
      }
    }
  } finally {
    await page.send('Emulation.clearDeviceMetricsOverride');
  }
}

// Stand up, sit back and deal, proven between hands because "Deal me in" does all three for the
// first hand. Each run opens a fresh Legends match, so the dealt hand is left to the turn timer.
export async function playManualStepsByKeyboard(activateByLabel, waitFor) {
  const enabledDeal = tableControlExpression([DEAL_CONTROL], { enabled: true });
  const between = await waitFor(enabledDeal, 90);
  if (!between) {
    unproven(
      'Private table',
      'the folded hand never finished, so the between-hands controls were not reached',
    );
    return;
  }

  const stood = await activateByLabel(/^stand up$/i);
  if (!stood.activated) {
    bad('Private table: manual steps', 'could not reach and activate "Stand up" by keyboard');
    return;
  }
  ok('Private table: "Stand up" reached and activated by keyboard');

  await waitFor('/Take seat \\d+/.test(document.body.innerText)', 20);
  const seated = await activateByLabel(/^take seat \d+$/i);
  if (!seated.activated) {
    bad('Private table: manual steps', 'could not reach and activate "Take seat" by keyboard');
    return;
  }
  ok(`Private table: "${seated.name.trim()}" reached and activated by keyboard`);

  await waitFor(enabledDeal, 20);
  const dealt = await activateByLabel(DEAL_CONTROL);
  if (!dealt.activated) {
    bad('Private table: manual steps', 'could not reach and activate the deal control by keyboard');
    return;
  }
  const started = await waitFor('/A hand is in progress/.test(document.body.innerText)', 20);
  if (started) ok(`Private table: "${dealt.name}", pressed with Enter, dealt a hand`);
  else bad('Private table: manual steps', `"${dealt.name}" was activated by keyboard and no hand started`);
}

/** One predicate for both refusing and starting the offline web app, so the two cannot drift. */
export function needsOfflineWeb(routes, journey) {
  return journey === undefined && routes.some((route) => route.offline === true);
}

/** Paths in `filter` (comma-separated) select routes; null keeps all of them and an empty filter none. */
export function selectedRoutes(routes, filter) {
  if (filter === null || filter === undefined) return routes;
  const wanted = filter
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
  return routes.filter((route) => {
    const path = route.path.split('?')[0];
    return wanted.some((item) => item === route.path || item === path);
  });
}

/**
 * The settle rule waits out every animation, and a decorative turn ring drains for up to 30 s. The
 * live-table journey keeps the default motion setting because it plays differently under reduced motion.
 */
export async function withReducedMotion(page, run) {
  await page.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  try {
    return await run();
  } finally {
    await page.send('Emulation.setEmulatedMedia', { features: [] });
  }
}

/** A narrowed run skips the cross-route journeys, and says so in the Summary. */
export function journeysSkippedFor(routeList) {
  if (routeList === null) return false;
  warn('Cross-route journeys', `NOT run: --routes ${routeList} narrowed this run`);
  return true;
}

/** Null when this run opens the notice. The line names the flag that left it unmeasured. */
export function entryNoticeSkipLine(journey, routes) {
  if (journey === 'entry-notice' || (journey === null && routes === null)) return null;
  if (journey !== null && routes !== null) {
    return `skip entry notice: --journey ${journey} and --routes ${routes} do not open it`;
  }
  if (journey !== null) return `skip entry notice: --journey ${journey} does not open it`;
  return `skip entry notice: --routes ${routes} does not open it`;
}

// `keyboard-audit.test.mjs` asserts every route wired to `checkPokerActions` declares `actionControls`.
export const ROUTES = [
  { title: 'Onboarding (home)', path: '/', extra: checkHomeHand },
  { title: 'Learn index', path: '/learn' },
  {
    title: 'Guided practice (lesson)',
    path: '/learn/pot-odds',
    extra: [checkFocusSurvivesUpdate, checkDisclosures],
  },
  { title: 'Scenario Lab', path: '/lab' },
  {
    title: 'Scenario Lab (a spot)',
    path: '/lab/fl-same-cards-under-the-gun',
    extra: [checkSliders, checkDisclosures],
  },
  { title: 'Your spots', path: '/lab/spots' },
  { title: 'Spot editor', path: '/lab/spots/edit?from=fl-same-cards-under-the-gun' },
  { title: 'AI Legends', path: '/legends' },
  { title: 'AI Legends (a profile)', path: '/legends/adaptive-exploiter' },
  { title: 'Legends hand review', path: '/legends/hand-review' },
  {
    title: 'Legends hand review (demo)',
    path: '/legends/hand-review/demo',
    extra: [checkCardText, checkDisclosures],
  },
  // The fixture of a table waiting on the learner, with every control enabled. A missing decision
  // row here is a defect.
  {
    title: 'Poker table + Coach (decision)',
    path: '/play?state=decision',
    extra: [checkPokerActions, checkDisclosures],
    actionControls: 'required',
  },
  // Before anybody sits there is nothing to decide. `playOneHandByKeyboard` covers the seated case.
  {
    title: 'Poker table (live)',
    path: '/play',
    extra: [checkPokerActions, checkDisclosures],
    actionControls: 'until-seated',
  },
  { title: 'Poker table (undealt)', path: '/play?state=undealt', extra: checkDisclosures },
  { title: 'Poker table (undealt reader)', path: '/play?state=undealt-reader', extra: checkDisclosures },
  { title: 'Poker table (seated out)', path: '/play?state=seated-out', extra: checkDisclosures },
  {
    title: 'Poker table (hand complete)',
    path: '/play?state=complete',
    extra: [checkCardText, checkDisclosures],
  },
  { title: 'Hand review (no session)', path: '/review', expect: REVIEW_EMPTY },
  { title: 'Hand review (sample hands)', path: '/review', offline: true, expect: REVIEW_SAMPLE_ROWS },
  { title: 'Your record', path: '/record' },
];

function portFromOrigin(origin) {
  const port = new URL(origin).port;
  return port === '' ? '3000' : port;
}

/** The first two flags naming one port. Each started server takes its port on every interface. */
export function clashingPorts(owned) {
  const seen = new Map();
  for (const [flag, origin] of owned) {
    const port = portFromOrigin(origin);
    const earlier = seen.get(port);
    if (earlier !== undefined) return { first: earlier, second: flag, port };
    seen.set(port, flag);
  }
  return null;
}

export function wrappedSelectVerdict(snapshot, { value, name }) {
  if (snapshot.missing) return `no select on the page, which shows "${snapshot.heading ?? '(no h1)'}"`;
  if (snapshot.value !== value || !snapshot.selected) {
    return `expected selection "${value}", got "${snapshot.value}"`;
  }
  if (snapshot.overlay !== snapshot.selected) {
    return `expected overlay "${snapshot.selected}", got "${snapshot.overlay ?? '(missing overlay)'}"`;
  }
  if (snapshot.ariaHidden !== 'true') return 'the visible duplicate is exposed to assistive technology';
  if (snapshot.name !== name) return `expected accessible name "${name}", got "${snapshot.name ?? ''}"`;
  return null;
}

async function readWrappedSelect(page, id) {
  const selector = `#${id}`;
  const snapshot = await page.evaluate(`(() => {
    const select = document.querySelector(${JSON.stringify(selector)});
    if (!select) return { missing: true, heading: document.querySelector('h1')?.textContent ?? null };
    const sibling = select.nextElementSibling;
    const overlay = sibling?.matches('.prl-select-wrap__value') ? sibling : null;
    const style = getComputedStyle(select);
    const range = document.createRange();
    if (overlay) range.selectNodeContents(overlay);
    return {
      value: select.value,
      selected: select.selectedOptions[0]?.label,
      overlay: overlay?.textContent,
      ariaHidden: overlay?.getAttribute('aria-hidden'),
      lines: range.getClientRects().length,
      focusVisible: select.matches(':focus-visible'),
      selectZ: Number(style.zIndex),
      overlayZ: overlay ? Number(getComputedStyle(overlay).zIndex) : null,
      outline: style.outlineStyle,
      halo: style.boxShadow,
    };
  })()`);
  if (snapshot.missing) return snapshot;
  const { root } = await page.send('DOM.getDocument', { depth: 0 });
  const { nodeId } = await page.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  const { nodes } = await page.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
  return { ...snapshot, name: nodes.find((node) => node.role?.value === 'combobox')?.name?.value };
}

async function auditLabTopic(page, checked, labId, topic) {
  await page.evaluate("document.querySelector('form.prl-lab-filters summary').focus()");
  await page.press('Tab');
  // Native type-ahead also selects an option on platforms where ArrowDown opens the OS picker.
  await page.press('f');
  const focused = await checked('Lab topic: keyboard change', labId, topic, 'Topic');
  if (
    focused?.focusVisible &&
    focused.lines > 1 &&
    focused.overlayZ > focused.selectZ &&
    focused.outline === 'solid' &&
    focused.halo !== 'none'
  ) {
    ok('Lab topic: focus keeps the wrapped value, outline and halo visible');
  } else {
    bad('Lab topic: focused wrap', JSON.stringify(focused));
  }

  for (const value of ['any', topic]) {
    // Seed the native state a history traversal can restore without a change event or React render.
    await page.evaluate(`(() => {
      document.querySelector('#prl-filter-topic').value = ${JSON.stringify(value)};
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      return new Promise(requestAnimationFrame);
    })()`);
    await checked(`Lab topic: pageshow restores ${value}`, labId, value, 'Topic');
  }
}

async function auditWrappedSelect(page) {
  section('Wrapped native selects');
  const labId = 'prl-filter-topic';
  const glossaryId = 'glossary-topic';
  const topic = 'fold-equity-and-bluffing';
  const checked = async (label, id, value, name) => {
    const snapshot = await readWrappedSelect(page, id);
    const problem = wrappedSelectVerdict(snapshot, { value, name });
    if (problem === null) ok(label, snapshot.overlay);
    else bad(label, problem);
    return snapshot;
  };
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 360,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } });
  try {
    await page.goto(`${WEB_ORIGIN}/lab`);
    // The filters start closed, and a select in a closed disclosure has no accessible name.
    await page.evaluate("document.querySelector('form.prl-lab-filters summary')?.focus()");
    await page.press('Enter');
    await delay(150);
    const initial = await checked('Lab topic: initial value', labId, 'any', 'Topic');
    // Without the select the steps below have nothing to drive, and the glossary still deserves its run.
    if (!initial.missing) await auditLabTopic(page, checked, labId, topic);

    await page.goto(`${WEB_ORIGIN}/learn/glossary`);
    const glossary = await readWrappedSelect(page, glossaryId);
    if (glossary.missing) {
      bad('Glossary topic: selected filter', wrappedSelectVerdict(glossary, { value: topic, name: '' }));
      return;
    }
    await page.evaluate(`(() => {
      const select = document.querySelector('#glossary-topic');
      select.value = ${JSON.stringify(topic)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('#glossary-search').focus();
    })()`);
    await checked('Glossary topic: selected filter', glossaryId, topic, 'Filter by topic');
    await page.send('Input.insertText', { text: 'zzzz-no-glossary-match' });
    await page.evaluate(`Array.from(document.querySelectorAll('main button'))
      .find((button) => button.textContent === 'Clear search and topic')?.focus()`);
    await page.press('Enter');
    await checked('Glossary topic: clearing the filter updates its value', glossaryId, '', 'Filter by topic');
  } finally {
    await page.send('Page.setFontSizes', { fontSizes: { standard: 16, fixed: 13 } });
    await page.send('Emulation.setDeviceMetricsOverride', {
      ...ROUTE_VIEWPORT,
      deviceScaleFactor: 1,
      mobile: false,
    });
  }
}

export const NOTICE_BACKGROUND_INERT = `['.prl-skip-link', '.prl-app'].every((selector) => {
  const node = document.querySelector(selector);
  return node !== null && node !== undefined && node.closest('[inert]') !== null;
})`;

/** The skip link comes first on a fresh load, so it must come first once the notice has closed. */
export function noticeClosedVerdict(state, nextStop) {
  if (state.open) return 'the notice is still open';
  if (state.closed !== '1') return `the closed marker is ${String(state.closed)}, not 1`;
  if (nextStop !== 'Skip to main content') return `the next Tab landed on "${nextStop}"`;
  return null;
}

/** A trap that works takes the key. Landing on Leave alone is also what Chrome's own wrap can do. */
export function shiftTabVerdict({ taken, landed, inside }) {
  if (taken !== true) return `the notice did not take Shift+Tab (defaultPrevented ${String(taken)})`;
  if (landed !== 'Leave' || !inside) return `Shift+Tab from the title landed on "${landed}"`;
  return null;
}

/**
 * Whether the notice has released the page. Movement is not measured here: `overflow: hidden` does
 * not stop a scripted `scrollTo`, so a scroll written from this page would pass while the page is locked.
 */
export const NOTICE_RELEASE_PROBE = `(() => {
  const root = document.documentElement;
  const inert = ['.prl-skip-link', '.prl-app'].filter((selector) => {
    const node = document.querySelector(selector);
    return node !== null && node !== undefined && node.closest('[inert]') !== null;
  });
  const scroller = document.scrollingElement;
  const tall = scroller !== null && scroller.scrollHeight > scroller.clientHeight + 1;
  const scrollTop = scroller === null ? 0 : scroller.scrollTop;
  return { locked: root.hasAttribute('data-notice-open'), inert, tall, scrollTop };
})()`;

const NOTICE_SCROLL_TOP = 'document.scrollingElement === null ? 0 : document.scrollingElement.scrollTop';

/** A wheel is real input, which `overflow: hidden` refuses, so only a wheel can show the lock. */
export async function readNoticeRelease(page, width) {
  const before = await page.evaluate(NOTICE_RELEASE_PROBE);
  const x = Math.min(120, width / 2);
  await page.send('Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    x,
    y: 80,
    deltaX: 0,
    deltaY: 480,
  });
  let scrollTop = before.scrollTop;
  for (let attempt = 0; attempt < 8 && scrollTop <= before.scrollTop + 1; attempt += 1) {
    await page.evaluate(
      'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
    );
    scrollTop = await page.evaluate(NOTICE_SCROLL_TOP);
    if (scrollTop <= before.scrollTop + 1) await delay(30);
  }
  const moved = scrollTop > before.scrollTop + 1;
  if (moved) {
    await page.evaluate(`(() => {
      const scroller = document.scrollingElement;
      if (scroller !== null) scroller.scrollTo({ top: ${before.scrollTop}, behavior: 'instant' });
    })()`);
  }
  return { locked: before.locked, inert: before.inert, tall: before.tall, moved };
}

export function noticeReleasedVerdict(state) {
  if (state.locked) return 'data-notice-open is still set';
  if (state.inert.length > 0) return `still inert: ${state.inert.join(', ')}`;
  if (!state.tall) return 'the page is not taller than the viewport, so scrolling was not exercised';
  if (!state.moved) return 'the document did not scroll';
  return null;
}

async function auditEntryNotice(page) {
  const url = `${WEB_ORIGIN}/`;
  const key = JSON.stringify(NOTICE_CLOSED_KEY);
  const openFresh = async () => {
    await page.evaluate(`(() => { try { sessionStorage.removeItem(${key}); } catch {} })()`);
    await page.goto(url);
    await waitForEntryNotice(page);
  };
  const active = async () => (await page.evaluate(DESCRIBE_ACTIVE)).name;
  const atViewport = async (width, height) => {
    await page.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  };
  const releaseState = async (width) => {
    // Short enough that the home page is taller than the window, which is the scroll the lock removes.
    await atViewport(width, 480);
    try {
      return await readNoticeRelease(page, width);
    } finally {
      await atViewport(width, 844);
    }
  };
  // Headless Chrome leaves the document unfocused, so `:focus` does not match the title. Emulation
  // also reports a hidden tab as visible, so it is off again before any other check reads the page.
  const titleFocus = async () => {
    await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    try {
      await page.evaluate(`document.querySelector('.prl-entry-notice__title')?.focus()`);
      const onTitle = await page.evaluate(
        `document.activeElement === document.querySelector('.prl-entry-notice__title')`,
      );
      const style = await page.evaluate(FOCUS_STYLE);
      await page.evaluate(`document.querySelector('.prl-entry-notice__title')?.focus()`);
      return onTitle ? style : null;
    } finally {
      await page.send('Emulation.setFocusEmulationEnabled', { enabled: false });
    }
  };
  // Where focus lands after the browser's own Shift+Tab is not stable in headless Chrome, so the trap
  // is judged by whether the key was taken: `defaultPrevented`, read after the notice's listener ran.
  const shiftTabFromTitle = async () => {
    await page.evaluate(`(() => {
      window.__prlShiftTabTaken = null;
      const read = (event) => {
        if (event.key !== 'Tab' || !event.shiftKey) return;
        window.__prlShiftTabTaken = event.defaultPrevented;
        window.removeEventListener('keydown', read);
      };
      window.addEventListener('keydown', read);
    })()`);
    await page.press('Tab', { shift: true });
    const taken = await page.evaluate('window.__prlShiftTabTaken');
    const landed = await active();
    const inside = await page.evaluate(`document.activeElement?.closest('.prl-entry-notice') !== null`);
    return shiftTabVerdict({ taken, landed, inside });
  };
  const closeWith = async (exit, width) => {
    await page.press(exit);
    const state = await readEntryNotice(page);
    await page.press('Tab');
    const closed = noticeClosedVerdict(state, await active());
    if (closed !== null) return closed;
    return noticeReleasedVerdict(await releaseState(width));
  };
  for (const width of [1440, 390]) {
    section(`Entry notice at ${String(width)}px  ${DIM}/${RESET}`);
    const check = (problem, label) => (problem === null ? ok(label) : bad(label, problem));
    await atViewport(width, 844);
    await openFresh();
    const initial = await active();
    check(
      initial === 'Read this first' ? null : `focus is on "${initial}"`,
      'Entry notice: focus starts on the title',
    );
    const inert = await page.evaluate(NOTICE_BACKGROUND_INERT);
    check(inert ? null : 'the skip link or the page is not inert', 'Entry notice: the background is inert');
    if (width === 1440) {
      await page.evaluate(`document.querySelectorAll('[inert]').forEach((el) => { el.inert = false; })`);
      const stripped = await page.evaluate(NOTICE_BACKGROUND_INERT);
      if (stripped) bad('Entry notice control', 'the inert check passed with inert stripped');
      else ok('Entry notice control: with inert stripped, the inert check fails');
      await openFresh();
    }
    const ring = await titleFocus();
    check(
      ring?.visible ? null : 'no visible change against the blurred title',
      'Entry notice: the title shows a focus indicator',
    );
    check(await shiftTabFromTitle(), 'Entry notice: Shift+Tab from the title wraps to Leave');
    if (width === 1440) {
      await openFresh();
      // Capture on the document runs before the notice's own listener there and stops it.
      await page.evaluate(`document.addEventListener('keydown', (event) => {
        const title = document.querySelector('.prl-entry-notice__title');
        if (event.key === 'Tab' && event.shiftKey && document.activeElement === title) {
          event.stopImmediatePropagation();
        }
      }, true)`);
      const untrapped = await shiftTabFromTitle();
      if (untrapped === null) {
        bad('Entry notice control', 'the Shift+Tab check passed with the notice listener bypassed');
      } else {
        ok('Entry notice control: with the notice listener bypassed, the Shift+Tab check fails', untrapped);
      }
      await openFresh();
      // A constructed sheet: the CSP has no 'unsafe-inline' for style-src, so an injected style element
      // never applies and this control would pass while the ring stayed.
      const removed = await page.evaluate(`(() => {
        const sheet = new CSSStyleSheet();
        const title = '.prl-entry-notice__title';
        sheet.replaceSync(
          title + ':focus,' + title + ':focus-visible{outline:none !important;box-shadow:none !important}',
        );
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
        return sheet.cssRules.length;
      })()`);
      const bare = await titleFocus();
      if (removed === 0) bad('Entry notice control', 'the ring override parsed to no rules');
      else if (bare === null)
        bad('Entry notice control', 'focus was not on the title, so nothing was measured');
      else if (bare.visible) {
        bad('Entry notice control', 'the title focus check passed with the ring removed');
      } else {
        ok('Entry notice control: with the ring removed, the title focus check fails');
      }
    }
    await openFresh();
    const stops = [];
    for (const shift of [false, false, true, true]) {
      await page.press('Tab', { shift });
      stops.push(await active());
    }
    const wrap = stops.join(' / ');
    check(
      wrap === 'Carry on / Leave / Carry on / Leave' ? null : wrap,
      'Entry notice: Tab and Shift+Tab stay inside',
    );
    check(await closeWith('Escape', width), 'Entry notice: Escape closes it and Tab reaches the skip link');
    if (width === 1440) {
      await page.evaluate(`document.documentElement.setAttribute('data-notice-open', 'true')`);
      const relocked = noticeReleasedVerdict(await releaseState(width));
      if (relocked === null) {
        bad('Entry notice control', 'the release check passed with the scroll lock put back');
      } else {
        ok('Entry notice control: with the scroll lock put back, the release check fails', relocked);
      }
      await page.evaluate(`document.documentElement.removeAttribute('data-notice-open')`);
      await page.evaluate(`document.documentElement.style.overflow = 'hidden'`);
      const held = noticeReleasedVerdict(await releaseState(width));
      if (held !== 'the document did not scroll') {
        bad(
          'Entry notice control',
          `the scroll check reported ${JSON.stringify(held)} with only overflow hidden`,
        );
      } else {
        ok(
          'Entry notice control: with overflow hidden and the attribute cleared, the scroll check fails',
          held,
        );
      }
      await page.evaluate(`document.documentElement.style.overflow = ''`);
    }
    if (width === 1440) {
      await openFresh();
      await page.evaluate(`window.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') event.stopPropagation();
      }, true)`);
      const swallowed = await closeWith('Escape', width);
      if (swallowed === null) bad('Entry notice control', 'the Escape check passed with Escape swallowed');
      else ok(`Entry notice control: with Escape swallowed, the Escape check fails (${swallowed})`);
    }
    await openFresh();
    await page.press('Tab');
    check(await closeWith('Enter', width), 'Entry notice: Carry on closes it and Tab reaches the skip link');
    await page.reload();
    const reloaded = await readEntryNotice(page);
    check(
      reloaded.hydrated && !reloaded.open && reloaded.closed === '1' ? null : JSON.stringify(reloaded),
      'Entry notice: stays closed after a reload in the same tab',
    );

    await openFresh();
    // Focus opens on the title, outside the tab sequence, so Leave is the second stop.
    await page.press('Tab');
    await page.press('Tab');
    const leaving = await active();
    if (leaving !== 'Leave') {
      check(
        `focus is on "${leaving}", not Leave`,
        'Entry notice: Leave opens a blank page and stores nothing',
      );
    } else {
      await page.dispatchKey('Enter');
      let destination = null;
      for (let attempt = 0; attempt < 50 && destination !== 'about:blank'; attempt += 1) {
        await delay(100);
        destination = await page.evaluate('location.href').catch(() => null);
      }
      // about:blank cannot read this origin's storage, so the marker is read back on the origin.
      await page.goto(url);
      const after = await readEntryNotice(page);
      check(
        destination === 'about:blank' && after.open && after.closed === null
          ? null
          : `reached ${String(destination)}, then ${JSON.stringify(after)}`,
        'Entry notice: Leave opens a blank page and stores nothing',
      );
    }
  }
  const clickNoticeText = async () => {
    const point = await page.evaluate(`(() => {
      const paragraph = document.querySelector('.prl-entry-notice__body p');
      const box = paragraph === null ? null : paragraph.getBoundingClientRect();
      if (box === null || box.width < 1 || box.height < 1) return null;
      return { x: box.x + box.width / 2, y: box.y + Math.min(12, box.height / 2) };
    })()`);
    if (point === null) return null;
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
    await page.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: point.x,
      y: point.y,
      button: 'left',
      clickCount: 1,
    });
    await page.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: point.x,
      y: point.y,
      button: 'left',
      clickCount: 1,
    });
    return page.evaluate('document.activeElement === document.body');
  };
  section(`Entry notice, focus on the body  ${DIM}/${RESET}`);
  await atViewport(1440, 844);
  await openFresh();
  const onBody = await clickNoticeText();
  if (onBody === null) {
    bad('Entry notice: Escape from the body', 'the notice text has no box to click');
  } else if (!onBody) {
    bad(
      'Entry notice: Escape from the body',
      `focus is on "${await active()}", not the body, so Escape was not exercised there`,
    );
  } else {
    ok('Entry notice: a click on the text leaves focus on the body');
    await page.press('Escape');
    const state = await readEntryNotice(page);
    const problem = state.open ? 'the notice is still open' : noticeReleasedVerdict(await releaseState(1440));
    if (problem === null) ok('Entry notice: Escape closes it when focus is on the body');
    else bad('Entry notice: Escape closes it when focus is on the body', problem);
    if (problem === null) {
      await openFresh();
      const again = await clickNoticeText();
      if (!again) {
        bad('Entry notice control', 'the body click did not leave focus on the body');
      } else {
        // A listener on the dialog never hears Escape while focus is on the body, which is outside it.
        await page.evaluate(`document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape' && document.activeElement === document.body) {
              event.stopImmediatePropagation();
            }
          }, true)`);
        await page.press('Escape');
        const held = await readEntryNotice(page);
        if (!held.open) {
          bad(
            'Entry notice control',
            'Escape from the body still closed the notice with the document listener bypassed',
          );
        } else {
          ok(
            'Entry notice control: with the document listener bypassed, Escape from the body leaves it open',
          );
        }
        await page.evaluate(`document.querySelector('.prl-entry-notice__title')?.focus()`);
        await page.press('Escape');
      }
    }
  }
}

async function auditNoticeSeed(page) {
  const problem = await wrongSeedControl(page, `${WEB_ORIGIN}/`);
  if (problem === null) bad('Entry notice seed control', 'a wrong key passed the absence check');
  else ok('Entry notice seed control: a wrong key fails the absence check', problem);
}

async function withPage(run) {
  const useTab = async (wsUrl) => {
    const page = await Page.open(wsUrl);
    try {
      await page.send('Page.enable');
      await page.send('Runtime.enable');
      await page.send('DOM.enable');
      await page.send('Network.enable');
      await page.send('Emulation.setDeviceMetricsOverride', {
        ...ROUTE_VIEWPORT,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await run(page);
    } finally {
      page.close();
    }
  };
  if (CDP_PORT !== null) {
    const origin = `http://127.0.0.1:${CDP_PORT}`;
    const response = await fetch(`${origin}/json/new?about:blank`, { method: 'PUT' });
    if (!response.ok) throw new Error(`could not open a Chrome tab on CDP port ${CDP_PORT}`);
    const tab = await response.json();
    try {
      await useTab(tab.webSocketDebuggerUrl);
    } finally {
      await fetch(`${origin}/json/close/${tab.id}`);
    }
    return;
  }
  const chrome = {
    headful: HEADFUL,
    port: 0,
    freshProfile: 'prl-keyboard-audit-',
    flags: ['--window-size=1440,900'],
    dim,
  };
  await withChrome(chrome, async ({ version, openTab }) => {
    console.log(`${DIM}  ${version.Browser} — ${HEADFUL ? 'headful' : 'headless'}${RESET}`);
    await useTab(await openTab());
  });
}

async function startOfflineWeb(servers) {
  if (!START) {
    if (!OFFLINE_WEB_GIVEN) return;
    const answer = await fetch(OFFLINE_WEB_ORIGIN, { headers: { accept: 'text/html' } }).catch(() => null);
    if (answer?.ok === true) offlineWeb.origin = OFFLINE_WEB_ORIGIN;
    else bad('Web app with no API', `${OFFLINE_WEB_ORIGIN} is not serving`);
    return;
  }
  const offline = new ManagedServer(
    'web with no API behind it',
    ['--filter', '@prl/web', 'start'],
    OFFLINE_WEB_ORIGIN,
    { NODE_ENV: 'production', PRL_API_ORIGIN: DEAD_API_ORIGIN, PORT: portFromOrigin(OFFLINE_WEB_ORIGIN) },
    { dim },
  );
  servers.push(offline);
  console.log(`${DIM}  starting a web app with no API behind it on ${OFFLINE_WEB_ORIGIN}...${RESET}`);
  offline.start();
  try {
    await offline.waitUntilReady(READY_TIMEOUT_SECONDS);
    offlineWeb.origin = OFFLINE_WEB_ORIGIN;
  } catch (error) {
    bad('Web app with no API', error instanceof Error ? error.message : String(error));
  }
}

async function main() {
  console.log(`\n${BOLD}Keyboard-only journey audit${RESET}  ${DIM}${WEB_ORIGIN}${RESET}`);
  console.log(
    `${DIM}  Real Chrome, real Input.dispatchKeyEvent. This is the check scripts/a11y-audit.mjs says it cannot do.${RESET}`,
  );

  // `--with-api` without `--start` would do nothing, so refuse it.
  if (WITH_API && !START) {
    console.error(
      `\n${RED}--with-api only means anything with --start; without it there is no API to start.${RESET}\n`,
    );
    process.exit(1);
  }
  if (!Number.isFinite(READY_TIMEOUT_SECONDS) || READY_TIMEOUT_SECONDS <= 0) {
    console.error(`\n${RED}--ready-timeout must be a positive number of seconds.${RESET}\n`);
    process.exit(1);
  }

  const servers = [];
  let exitCode = 0;

  try {
    const requestedJourney = new Map([
      ['replay-timeline', auditReplayTimeline],
      ['learn-recording', auditLearnRecording],
      ['wrapped-select', auditWrappedSelect],
      ['entry-notice', auditEntryNotice],
      ['turn-in-view', auditTurnInView],
      ['quick-deals', auditQuickDeals],
    ]).get(JOURNEY);
    if (JOURNEY !== null && (requestedJourney === undefined || ROUTE_LIST !== null)) {
      throw new Error(
        '--journey takes replay-timeline, learn-recording, wrapped-select, entry-notice, turn-in-view or ' +
          'quick-deals, without --routes',
      );
    }
    if (CDP_PORT !== null && !/^\d{1,5}$/u.test(CDP_PORT)) {
      throw new Error('--cdp-port must name a local Chrome debugging port');
    }
    // A sweep of nothing is not a pass, and it is refused before any server starts.
    const routes = selectedRoutes(ROUTES, ROUTE_LIST);
    if (routes.length === 0) {
      throw new Error(
        ROUTE_LIST === null
          ? 'the route list is empty, so this run would audit no page at all'
          : `--routes ${ROUTE_LIST} matched nothing in the audit route list`,
      );
    }
    const offlineNeeded = needsOfflineWeb(routes, requestedJourney);
    if (START) {
      const owned = [
        ['--web', WEB_ORIGIN],
        ...(WITH_API ? [['--api', API_ORIGIN]] : []),
        ...(offlineNeeded ? [['--offline-web', OFFLINE_WEB_ORIGIN]] : []),
      ];
      // Each port is free before anything starts, so only this catches two servers sent to one port.
      const clash = clashingPorts(owned);
      if (clash !== null) {
        throw new Error(
          `${clash.first} and ${clash.second} both name port ${clash.port}, and --start starts a server on ` +
            'each. Pass a different port for one of them.',
        );
      }
      for (const [, url] of owned) {
        await refuseOccupiedPort(
          url,
          '--start drives a server this run started, so it will not score one it did not. Stop it, pass ' +
            'another --web, --api or --offline-web, or leave out --start to drive that server on purpose.',
        );
      }
      if (WITH_API) {
        // Inherit DATABASE_URL and do not force NODE_ENV=production, which refuses `.env`'s dev secrets.
        // PUBLIC_WEB_ORIGIN must be this audit's origin, or CORS and the WebSocket Origin check answer
        // `forbidden`.
        const api = new ManagedServer(
          'api',
          ['--filter', '@prl/api', 'start'],
          new URL('/api/v1/health', API_ORIGIN).toString(),
          {
            PORT: portFromOrigin(API_ORIGIN),
            HOST: '127.0.0.1',
            PUBLIC_WEB_ORIGIN: new URL(WEB_ORIGIN).origin,
            // Every loopback caller shares one address bucket, and this audit alone spends 187 of the
            // default 300 a minute, so any other local client of this port can push its pages into 429s.
            RATE_LIMIT_MAX: '3000',
          },
          { dim },
        );
        servers.push(api);
        console.log(`${DIM}  starting the API on ${API_ORIGIN}...${RESET}`);
        api.start();
        await api.waitUntilReady(READY_TIMEOUT_SECONDS);
      }
      const web = new ManagedServer(
        'web',
        ['--filter', '@prl/web', 'start'],
        WEB_ORIGIN,
        {
          NODE_ENV: 'production',
          PRL_API_ORIGIN: API_ORIGIN,
          PORT: portFromOrigin(WEB_ORIGIN),
        },
        { dim },
      );
      servers.push(web);
      console.log(`${DIM}  starting the web app on ${WEB_ORIGIN}...${RESET}`);
      web.start();
      await web.waitUntilReady(READY_TIMEOUT_SECONDS);
    }

    const probe = await fetch(WEB_ORIGIN, { headers: { accept: 'text/html' } }).catch(() => null);
    if (probe === null || !probe.ok) {
      console.error(`\n${RED}${WEB_ORIGIN} is not serving. Start it first, or pass --start:${RESET}`);
      console.error(`${DIM}  pnpm --filter @prl/web build && pnpm --filter @prl/web start${RESET}\n`);
      throw new Error(`${WEB_ORIGIN} is not serving`);
    }

    // Is this our app? The marker is the shell class the root layout always emits. Against an unrelated
    // app on :3000 a review got thirty failures that were true of somebody else's page.
    const landing = await probe.text();
    if (!landing.includes('prl-app') && !landing.includes('prl-shell')) {
      console.error(`\n${RED}${WEB_ORIGIN} is serving, but it is not Poker Risk Lab.${RESET}`);
      console.error(
        `${DIM}  No 'prl-app' or 'prl-shell' in the landing HTML (${landing.length} bytes). ` +
          `Something else is on that port.${RESET}`,
      );
      console.error(`${DIM}  Pass --web <origin>, or set PRL_WEB_ORIGIN.${RESET}\n`);
      throw new Error(`${WEB_ORIGIN} is serving something that is not Poker Risk Lab`);
    }

    if (offlineNeeded) {
      await startOfflineWeb(servers);
    }

    let journeys = 0;
    await withPage(async (page) => {
      await auditNoticeSeed(page);
      if (JOURNEY === 'entry-notice' || (requestedJourney === undefined && ROUTE_LIST === null)) {
        journeys += 1;
        await auditEntryNotice(page);
        await page.send('Emulation.setDeviceMetricsOverride', {
          ...ROUTE_VIEWPORT,
          deviceScaleFactor: 1,
          mobile: false,
        });
      } else {
        const skipLine = entryNoticeSkipLine(JOURNEY, ROUTE_LIST);
        if (skipLine !== null) warn('Entry notice', skipLine);
      }
      if (JOURNEY === 'entry-notice') return;
      await page.seedNotice();
      if (requestedJourney !== undefined) {
        journeys += 1;
        await requestedJourney(page);
        return;
      }
      await withReducedMotion(page, async () => {
        for (const route of routes) {
          journeys += 1;
          try {
            await auditRoute(page, route);
          } catch (error) {
            bad(`${route.title}: audit`, error instanceof Error ? error.message : String(error));
          }
        }
      });
      if (journeysSkippedFor(ROUTE_LIST)) return;
      journeys += 16;
      try {
        await auditWrappedSelect(page);
      } catch (error) {
        bad('Wrapped selects: audit', error instanceof Error ? error.message : String(error));
      }
      try {
        await auditReplayTimeline(page);
      } catch (error) {
        bad('Replay timeline: audit', error instanceof Error ? error.message : String(error));
      }
      try {
        await auditNarrowViewport(page);
      } catch (error) {
        bad('Narrow viewport: audit', error instanceof Error ? error.message : String(error));
      }
      try {
        await auditStickyBarOcclusion(page);
      } catch (error) {
        bad('Sticky bar: audit', error instanceof Error ? error.message : String(error));
      }
      try {
        await auditSpotGlanceOcclusion(page);
      } catch (error) {
        bad('Spot glance: audit', error instanceof Error ? error.message : String(error));
      }
      try {
        await auditBarHoldsOneRow(page);
      } catch (error) {
        bad('Bar row: audit', error instanceof Error ? error.message : String(error));
      }
      try {
        await auditCoachPeekOcclusion(page);
      } catch (error) {
        bad('Coach peek: audit', error instanceof Error ? error.message : String(error));
      }
      try {
        await auditCoachSheetOpen(page);
      } catch (error) {
        bad('Coach sheet: audit', error instanceof Error ? error.message : String(error));
      }
      try {
        await playOneHandByKeyboard(page);
      } catch (error) {
        bad('Private table: audit', error instanceof Error ? error.message : String(error));
      }
      // First, because the turns played to a flop can end the match this one resumes.
      try {
        await auditQuickDeals(page);
      } catch (error) {
        bad('Quick deals: audit', error instanceof Error ? error.message : String(error));
      }
      try {
        await auditTurnInView(page);
      } catch (error) {
        bad('Turn in view: audit', error instanceof Error ? error.message : String(error));
      }
      try {
        await auditAccountDeletionFocus(page);
      } catch (error) {
        bad('Account deletion: audit', error instanceof Error ? error.message : String(error));
      }
      try {
        await auditQuizRevealFocus(page);
      } catch (error) {
        bad('Quiz reveal: audit', error instanceof Error ? error.message : String(error));
      }
      try {
        await auditQuizBackPlace(page);
      } catch (error) {
        bad('Quiz Back: audit', error instanceof Error ? error.message : String(error));
      }
      try {
        await auditLessonContents(page);
      } catch (error) {
        bad('Lesson contents: audit', error instanceof Error ? error.message : String(error));
      }
      try {
        await auditLearnRecording(page);
      } catch (error) {
        bad('Learn recording: audit', error instanceof Error ? error.message : String(error));
      }
      try {
        await auditDeferredOnWorker(page);
      } catch (error) {
        bad('Deferred figure: audit', error instanceof Error ? error.message : String(error));
      }
    });
    if (journeys === 0) bad('scope', 'no journey ran, so nothing was audited');
  } catch (error) {
    console.error(`\n${RED}${error instanceof Error ? error.message : String(error)}${RESET}\n`);
    exitCode = 1;
  } finally {
    // Before any `process.exit`, which skips `finally`.
    for (const server of servers) server.stop();
  }

  if (exitCode !== 0) process.exit(exitCode);

  if (JSON_OUT !== null) {
    await writeFile(JSON_OUT, `${JSON.stringify({ origin: WEB_ORIGIN, record }, null, 2)}\n`);
    console.log(`\n${DIM}  wrote ${JSON_OUT}${RESET}`);
  }

  console.log(`\n${BOLD}Summary${RESET}`);
  console.log(`  ${GREEN}${passed} check(s) passed${RESET}`);
  console.log(`  ${DIM}${notApplicable.length} check(s) not applicable on the route they ran on${RESET}`);
  for (const entry of notApplicable) console.log(`${DIM}    - ${entry}${RESET}`);
  if (warnings.length > 0) {
    console.log(`  ${YELLOW}${warnings.length} warning(s)${RESET}`);
    for (const warning of warnings) console.log(`${YELLOW}    - ${warning}${RESET}`);
  }
  if (failures.length > 0) {
    console.log(`  ${RED}${failures.length} failure(s)${RESET}`);
    for (const failure of failures) console.log(`${RED}    - ${failure}${RESET}`);
  }
  const refusal = keyboardVerdict({ passed, failed: failures.length });
  if (refusal !== null) {
    console.log(failures.length > 0 ? '' : `\n${RED}${BOLD}FAIL — ${refusal}${RESET}\n`);
    process.exit(1);
  }
  console.log(`${GREEN}${BOLD}\nKeyboard audit passed.${RESET}\n`);
}

/** Why the run fails, or null. Zero failures over zero checks is not a clean run. */
export function keyboardVerdict({ passed, failed }) {
  if (failed > 0) return `${failed} check(s) failed.`;
  if (passed === 0) return 'no check ran at all, so nothing was proven.';
  return null;
}

if (import.meta.main) await main();

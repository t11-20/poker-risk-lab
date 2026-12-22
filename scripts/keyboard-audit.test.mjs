#!/usr/bin/env node
/**
 * Tests for the pure half of `scripts/keyboard-audit.mjs`, the poker-action matcher, which card
 * elements need a name, and the gate wiring in `package.json`. An action button's
 * `textContent` is `Fold0 units`, and `/^fold\b/i` misses it, so the old matcher checked one button in three.
 * The names below are what Chrome reported for `/play?state=decision`. Reverting the matcher fails
 * 5 of 21 tests.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import {
  actionControlName,
  auditFocusReach,
  auditLog,
  auditRoute,
  cardElementVerdict,
  centreMarkerSource,
  checkDisclosures,
  checkHomeHand,
  clashingPorts,
  computedOnVerdict,
  DESCRIBE_ACTIVE,
  DESCRIBE_TAB_STOP,
  entryNoticeSkipLine,
  FOCUS_STYLE,
  FOCUSABLE_SET,
  HOME_HAND_STEPS,
  homeHandVerdict,
  insideClosedDetails,
  isPokerActionName,
  journeysSkippedFor,
  keyboardVerdict,
  NOTICE_BACKGROUND_INERT,
  NOTICE_RELEASE_PROBE,
  needsOfflineWeb,
  noticeClosedVerdict,
  noticeReleasedVerdict,
  playManualStepsByKeyboard,
  ROUTE_VIEWPORT,
  ROUTES,
  readNoticeRelease,
  STAMP_FOCUSABLE,
  selectedRoutes,
  shiftTabVerdict,
  timelineMarkerVerdict,
  withReducedMotion,
  wrappedSelectVerdict,
} from './keyboard-audit.mjs';
import { settledPaintSource } from './page-settle.mjs';

describe('the replay timeline marker', () => {
  const marker = '.prl-timeline__marker[aria-current="step"]';
  const documentWith = (selected) => ({
    querySelector: (selector) => (selector === 'h1' ? { textContent: 'Hand not found' } : selected),
  });

  it('names the page it found instead of throwing a TypeError when the timeline is missing', () => {
    const snapshot = runInNewContext(centreMarkerSource(marker), { document: documentWith(null) });
    assert.match(
      timelineMarkerVerdict(snapshot, '/review/hand-0042'),
      /\/review\/hand-0042 rendered no current timeline marker; the page shows "Hand not found"/u,
    );
  });

  it('centres and focuses the marker when it is there', () => {
    const calls = [];
    const selected = {
      scrollIntoView: (options) => calls.push(['scroll', options.block]),
      focus: (options) => calls.push(['focus', options.preventScroll]),
    };
    const snapshot = runInNewContext(centreMarkerSource(marker), { document: documentWith(selected) });
    assert.equal(timelineMarkerVerdict(snapshot, '/review/hand-0042'), null);
    assert.deepEqual(calls, [
      ['scroll', 'center'],
      ['focus', true],
    ]);
  });
});

describe('the wrapped select verdict', () => {
  const expected = { value: 'fold-equity-and-bluffing', name: 'Topic' };
  const snapshot = {
    ...expected,
    selected: 'Fold equity and bluffing (2)',
    overlay: 'Fold equity and bluffing (2)',
    ariaHidden: 'true',
  };

  it('accepts the named control and its matching, hidden copy', () => {
    assert.equal(wrappedSelectVerdict(snapshot, expected), null);
  });

  it('rejects a stale or missing overlay after the native selection changes', () => {
    assert.match(wrappedSelectVerdict({ ...snapshot, overlay: 'All (36)' }, expected), /got "All \(36\)"/u);
    assert.match(wrappedSelectVerdict({ ...snapshot, overlay: undefined }, expected), /missing overlay/u);
  });

  it('rejects a selection that did not change, a duplicate in the accessibility tree or a lost name', () => {
    assert.match(wrappedSelectVerdict({ ...snapshot, value: 'any' }, expected), /expected selection/u);
    assert.match(wrappedSelectVerdict({ ...snapshot, ariaHidden: null }, expected), /assistive technology/u);
    assert.match(wrappedSelectVerdict({ ...snapshot, name: '' }, expected), /expected accessible name/u);
  });

  it('names the page that rendered instead of the select', () => {
    const missing = { missing: true, heading: 'This screen did not load' };
    assert.equal(
      wrappedSelectVerdict(missing, expected),
      'no select on the page, which shows "This screen did not load"',
    );
  });
});

// Not a DOM node, because the matcher also runs stringified in the page.
const button = (ariaLabel, textContent) => ({
  getAttribute: (name) => (name === 'aria-label' ? ariaLabel : null),
  textContent,
});

const DECISION_ROW = [
  button('fold, costs 0 units, gives up the hand and any claim on the pot', 'Fold0 units'),
  button('call 35 units', 'Call35 units'),
  button('raise to 70 units, 70 units out of your stack', 'Raise to 7070 units'),
];

const DECISION_ROW_UNLABELLED = DECISION_ROW.map((control) => button(null, control.textContent));

const NOT_ACTIONS = [
  'Folding costs nothing and gives up any claim on the pot.',
  'Deal me in',
  'Play with somebody you know',
  'Deal a hand',
  'Deal the next hand',
  'Take seat 3',
  'Stand up',
  'Show the analysis',
  'Start a private table',
  'Join that table',
  'Menu',
  'Close menu',
  'Callout',
  'Betting basics',
  'Checkbox',
  'Recalculate the equity',
  'Bettors are not tracked here',
];

const oldIsPokerActionName = (name) => /^(fold|check|call|bet|raise|all.?in)\b/i.test(name);
const oldActionControlName = (control) => (control.textContent ?? '').replace(/\s+/gu, ' ').trim();

describe('naming a control the way a reader meets it', () => {
  it('prefers the accessible name, which is the sentence the app wrote for it', () => {
    assert.equal(
      actionControlName(DECISION_ROW[0]),
      'fold, costs 0 units, gives up the hand and any claim on the pot',
    );
    assert.equal(actionControlName(DECISION_ROW[1]), 'call 35 units');
  });

  it('falls back to the text when there is no label, and collapses the two spans', () => {
    assert.equal(actionControlName(DECISION_ROW_UNLABELLED[0]), 'Fold0 units');
    assert.equal(actionControlName(button('   ', ' Raise to 70  70 units ')), 'Raise to 70 70 units');
  });

  it('is empty rather than throwing for a control with neither', () => {
    assert.equal(actionControlName(button(null, null)), '');
  });
});

describe('finding the decision row', () => {
  it('matches every control in it, by label', () => {
    const matched = DECISION_ROW.map(actionControlName).filter(isPokerActionName);
    assert.equal(
      matched.length,
      DECISION_ROW.length,
      `only ${matched.length} of ${DECISION_ROW.length} controls matched: ${matched.join(' | ')}`,
    );
  });

  it('matches every control in it from the two-span text alone', () => {
    // `Fold0 units` has no word boundary between the word and the cost.
    const matched = DECISION_ROW_UNLABELLED.map(actionControlName).filter(isPokerActionName);
    assert.deepEqual(matched, ['Fold0 units', 'Call35 units', 'Raise to 7070 units']);
  });

  it('does not fire on prose or on the other controls around it', () => {
    assert.ok(NOT_ACTIONS.length >= 12, `the negative set is too small to prove anything: ${NOT_ACTIONS}`);
    const fired = NOT_ACTIONS.filter(isPokerActionName);
    assert.deepEqual(fired, [], `the matcher fired on ${fired.join(' | ')}`);
  });

  it('still recognises the actions this app does not currently render', () => {
    // Not on the fixture route, so the browser run would not notice if these were lost.
    for (const name of ['check, costs 0 units, stays in the hand', 'Bet to 200', 'All in', 'all-in']) {
      assert.equal(isPokerActionName(name), true, `${name} must be recognised as a poker action`);
    }
  });
});

describe('the matcher the audit used to have', () => {
  it('missed two of the three controls, which is why the boundary changed', () => {
    // The negative control. The old matcher sees one button of three.
    const seen = DECISION_ROW_UNLABELLED.map(oldActionControlName).filter(oldIsPokerActionName);
    assert.deepEqual(
      seen,
      ['Raise to 7070 units'],
      'the old matcher is supposed to see only the control whose label happens to carry a space',
    );
  });

  it('would have been right if it had ever been given a label', () => {
    // `\b` is right about `fold, costs`. The fault was reading `textContent`.
    assert.equal(oldIsPokerActionName('fold, costs 0 units, gives up the hand'), true);
    assert.equal(oldIsPokerActionName('Fold0 units'), false);
    assert.equal(isPokerActionName('Fold0 units'), true);
  });
});

describe('the matcher survives being stringified into the page', () => {
  it('carries no reference to anything outside itself', () => {
    // `new Function` reproduces the page's scope, which has globals and no module bindings.
    const injected = new Function(
      `const prlActionName = ${String(actionControlName)};
       const prlIsAction = ${String(isPokerActionName)};
       return prlIsAction(prlActionName(arguments[0]));`,
    );
    assert.equal(injected(DECISION_ROW[0]), true);
    assert.equal(injected(button(null, 'Deal me in')), false);
  });
});

/** Enough of an element for `cardElementVerdict`, which only walks attributes, children and parents. */
function node(attributes, children = [], text = '') {
  const element = {
    getAttribute: (name) => attributes[name] ?? null,
    children,
    parentElement: null,
    get textContent() {
      return text + children.map((child) => child.textContent).join('');
    },
  };
  for (const child of children) child.parentElement = element;
  return element;
}

/** As `<PlayingCard>` and `<CardRow>` render them now: an image card, a strip, an open slot. */
function boardRow() {
  const image = node({ class: 'prl-card__image', alt: '', 'aria-hidden': 'true' });
  const card = node({ class: 'prl-card prl-card--md', role: 'img', 'aria-label': 'king of hearts' }, [image]);
  const slot = node({ class: 'prl-card-row__slot', 'aria-hidden': 'true' });
  const strip = node({ class: 'prl-card-row__cards' }, [card, slot]);
  return { image, card, slot, strip };
}

describe('which card elements a reader has to be able to name', () => {
  it('keeps the name on a card drawn by an image', () => {
    assert.equal(cardElementVerdict(boardRow().card), 'named');
  });

  it('skips the decorative image inside a named card, and an open slot, which are aria-hidden', () => {
    const { image, slot } = boardRow();
    assert.equal(cardElementVerdict(image), 'hidden');
    assert.equal(cardElementVerdict(slot), 'hidden');
  });

  it('skips anything inside an aria-hidden subtree, not only the element marked', () => {
    const inner = node({ class: 'prl-card__face' });
    node({ 'aria-hidden': 'true' }, [node({ class: 'prl-card' }, [inner])]);
    assert.equal(cardElementVerdict(inner), 'hidden');
  });

  it('counts a strip of named cards as carrying their names', () => {
    assert.equal(cardElementVerdict(boardRow().strip), 'named');
  });

  it('still reports a visible card with no name, and a strip whose only card has none', () => {
    const bare = node({ class: 'prl-card', role: 'img' }, [node({ class: 'prl-card__image', alt: '' })]);
    assert.equal(cardElementVerdict(bare), 'unnamed');
    assert.equal(cardElementVerdict(node({ class: 'prl-card-row__cards' }, [bare])), 'unnamed');
    const hiddenName = node({ class: 'prl-card-row__cards' }, [
      node({ 'aria-hidden': 'true' }, [node({ role: 'img', 'aria-label': 'ace of spades' })]),
    ]);
    assert.equal(cardElementVerdict(hiddenName), 'unnamed', 'a name hidden from readers is no name');
  });

  it('accepts a visually hidden name, as the empty board uses', () => {
    const empty = node({ class: 'prl-card-row__empty' }, [
      node({ class: 'prl-visually-hidden' }, [], 'no cards yet'),
    ]);
    assert.equal(cardElementVerdict(empty), 'named');
  });

  it('carries no reference to anything outside itself', () => {
    const injected = new Function(
      `const verdict = ${String(cardElementVerdict)}; return verdict(arguments[0]);`,
    );
    assert.equal(injected(boardRow().image), 'hidden');
    assert.equal(injected(boardRow().strip), 'named');
  });
});

const extrasOf = (route) => {
  if (route.extra === undefined) return [];
  return Array.isArray(route.extra) ? route.extra : [route.extra];
};

describe('every route says what it expects to find', () => {
  it('declares actionControls wherever the poker check runs', () => {
    const checked = ROUTES.filter((route) =>
      extrasOf(route).some((check) => check.name === 'checkPokerActions'),
    );
    assert.ok(checked.length > 0, 'no route runs the poker-action check at all, so it proves nothing');
    for (const route of checked) {
      assert.ok(
        route.actionControls === 'required' || route.actionControls === 'until-seated',
        `${route.path} runs the poker check without declaring actionControls; the check then has ` +
          'nothing to compare what it found against, which is the state it spent two releases in',
      );
    }
    assert.ok(
      checked.some((route) => route.actionControls === 'required'),
      'at least one route must REQUIRE a decision row, or nothing can ever fail for its absence',
    );
  });

  it('keeps the disclosure check on a route that renders disclosures', () => {
    const checked = ROUTES.filter((route) =>
      extrasOf(route).some((check) => check.name === 'checkDisclosures'),
    );
    assert.ok(
      checked.some((route) => route.path === '/play?state=decision'),
      'no route with real disclosures runs the disclosure check, so it proves nothing',
    );
  });

  it('holds enough routes to be a journey audit', () => {
    assert.ok(ROUTES.length >= 12, `only ${ROUTES.length} route(s) are audited`);
    for (const route of ROUTES) {
      assert.equal(typeof route.title, 'string');
      assert.ok(route.path.startsWith('/'), `${route.path} is not a route on this origin`);
    }
  });

  it('sweeps the table fixtures without a reader decision and checks their disclosures (REGRESSION)', () => {
    for (const state of ['undealt', 'undealt-reader', 'seated-out']) {
      const route = ROUTES.find(({ path }) => path === `/play?state=${state}`);
      assert.equal(route?.extra?.name, 'checkDisclosures', state);
    }
  });
});

describe('a wired route with no disclosure', () => {
  it('fails loudly instead of returning as though it had checked one', async () => {
    const page = {
      evaluate: (source) => {
        if (source === "document.querySelectorAll('details > summary').length") return 0;
        throw new Error(`unexpected evaluation: ${source}`);
      },
    };
    await checkDisclosures(page, { title: 'Disclosure fixture' });
    const entry = auditLog.record.findLast((item) => item.label === 'Disclosure fixture: disclosure');
    assert.equal(entry?.level, 'fail');
    assert.match(entry?.detail ?? '', /no <details>/u);
  });
});

describe('the hand on the home page', () => {
  const run = async (states) => {
    const answers = [true, ...states];
    const pressed = [];
    const page = { press: async (key) => pressed.push(key), evaluate: async () => answers.shift() };
    const from = auditLog.record.length;
    await checkHomeHand(page, { title: 'home' });
    return { pressed, log: auditLog.record.slice(from) };
  };
  const wanted = HOME_HAND_STEPS.map(({ want }) => want);

  it('is wired to the home route', () => {
    assert.equal(ROUTES.find((route) => route.path === '/')?.extra, checkHomeHand);
  });

  it('passes when nothing shows before a choice and the next Tab after one reaches the link', async () => {
    const { pressed, log } = await run(wanted);
    assert.deepEqual(pressed, ['Tab', 'Space', 'ArrowRight', 'Tab']);
    assert.equal(log.length, 1);
    assert.equal(log[0].level, 'pass');
  });

  it('NEGATIVE CONTROL: fails when the answer shows early, stays shut, or its link is not next', async () => {
    const early = await run([{ ...wanted[0], answer: true }]);
    assert.match(JSON.stringify(early.log), /after Tab, answer is true, expected false/u);
    const shut = await run([wanted[0], { ...wanted[1], answer: false }]);
    assert.match(JSON.stringify(shut.log), /after Space, answer is false, expected true/u);
    const past = await run([...wanted.slice(0, 3), { ...wanted[3], focus: 'Every number' }]);
    assert.match(JSON.stringify(past.log), /focus is Every number, expected How to price a call/u);
    for (const { log } of [early, shut, past]) assert.equal(log[0].level, 'fail');
  });

  it('names every field that differs, and nothing when none do', () => {
    assert.equal(homeHandVerdict(wanted[1], wanted[1]), null);
    assert.match(homeHandVerdict(wanted[0], wanted[1]), /answer is false.*; fold is false/u);
  });
});

describe('the verdict main() exits on', () => {
  it('refuses a run in which no check passed, though none failed [empty subject: verdict]', () => {
    assert.equal(keyboardVerdict({ passed: 0, failed: 0 }), 'no check ran at all, so nothing was proven.');
    assert.equal(keyboardVerdict({ passed: 1, failed: 0 }), null);
    assert.equal(keyboardVerdict({ passed: 1, failed: 1 }), '1 check(s) failed.');
  });
});

describe('the gate starts its own servers, on a port nothing else claims', () => {
  const PACKAGE_JSON = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

  it('runs the audit with a lifecycle rather than expecting one to be there', () => {
    const script = PACKAGE_JSON.scripts['test:keyboard'];
    assert.ok(typeof script === 'string' && script !== '', 'package.json has no `test:keyboard`');
    // The private-table journey needs an API.
    assert.match(script, /--start\b/u);
    assert.match(script, /--with-api\b/u);
    assert.match(script, /scripts\/keyboard-audit\.mjs/u);
  });

  it('claims a port no other gate in package.json claims', () => {
    // Two gates on one port collide under `verify`. Read off the scripts, not a comment. The API port
    // is left out, because `test:a11y`, `test:ax` and `test:keyboard` all need 3001 since
    // `apps/web/next.config.ts` freezes the `/api/*` rewrite, and they never run at once.
    const claimed = new Map();
    const collisions = [];
    for (const [name, body] of Object.entries(PACKAGE_JSON.scripts)) {
      const web = /PRL_WEB_ORIGIN=http:\/\/127\.0\.0\.1:(\d+)/u.exec(body);
      if (web === null) continue;
      const port = web[1];
      if (claimed.has(port)) collisions.push(`${claimed.get(port)} and ${name} both bind :${port}`);
      claimed.set(port, name);
    }
    assert.ok(
      claimed.size >= 3,
      `only ${claimed.size} gate(s) declared a web origin; the sweep read nothing`,
    );
    assert.deepEqual(collisions, []);
    assert.equal(claimed.get('3464'), 'test:keyboard');
  });

  it('is one of the gates `verify` actually runs', () => {
    // Nothing else proves `verify` lists the keyboard gate.
    const gates = /for\s+gate\s+in\s+([^;]+);\s*do/u.exec(PACKAGE_JSON.scripts.verify);
    assert.notEqual(gates, null, 'the `verify` script no longer has a `for gate in ...; do` clause');
    assert.ok(
      gates[1].trim().split(/\s+/u).includes('test:keyboard'),
      'keyboard operability is back to depending on somebody remembering to run it',
    );
  });
});

describe('the Coach peek skips what a closed details cannot focus', () => {
  const SELECTOR = 'details:not([open]) > :not(summary)';

  // `closest` answers the way the page DOM would for this one selector.
  const element = (tagName, match) => ({
    tagName,
    closest(selector) {
      assert.equal(selector, SELECTOR);
      return match;
    },
  });

  it('skips a focusable descendant of a closed details', () => {
    assert.equal(insideClosedDetails(element('BUTTON', { tagName: 'DIV' })), true);
  });

  it('keeps the summary, which can still take focus', () => {
    assert.equal(insideClosedDetails(element('SUMMARY', null)), false);
  });

  it('keeps a control that is not inside a closed details', () => {
    assert.equal(insideClosedDetails(element('A', null)), false);
  });

  it('the peek check calls this rule rather than a second copy of the selector', () => {
    const source = readFileSync(new URL('./keyboard-audit.mjs', import.meta.url), 'utf8');
    const start = source.indexOf('async function auditCoachPeekOcclusion');
    assert.ok(start >= 0, 'auditCoachPeekOcclusion was not found, so this checked nothing');
    const next = source.slice(start + 1).search(/\n(?:export )?(?:async )?function /u);
    const body = next === -1 ? source.slice(start) : source.slice(start, start + 1 + next);
    assert.ok(
      body.includes('!insideClosedDetails(element)'),
      'the peek check does not filter its controls through the shared rule',
    );
    assert.equal(
      body.includes('details:not([open])'),
      false,
      'the selector is copied into the page script instead of the shared function',
    );
  });
});

describe('where the deferred figures were computed', () => {
  it('passes only when every figure arrived and came from the expected thread', () => {
    assert.equal(computedOnVerdict({ marks: ['worker', 'worker'], pending: 0 }, 'worker'), null);
    assert.equal(computedOnVerdict({ marks: ['here'], pending: 0 }, 'here'), null);
  });

  it('NEGATIVE CONTROL — names a figure the fallback computed', () => {
    assert.match(
      computedOnVerdict({ marks: ['worker', 'here'], pending: 0 }, 'worker') ?? '',
      /1 of 2 deferred figure\(s\) computed on "here", not "worker"/u,
    );
  });

  it('refuses a figure still pending, and a page with no marked figure', () => {
    assert.match(computedOnVerdict({ marks: ['worker'], pending: 1 }, 'worker') ?? '', /never arrived/u);
    assert.match(computedOnVerdict({ marks: [], pending: 0 }, 'worker') ?? '', /nothing was checked/u);
  });
});

describe('narrowing the route list', () => {
  it('needs the offline web app only for a route sweep that includes an offline route', () => {
    assert.equal(needsOfflineWeb(ROUTES, undefined), true);
    assert.equal(needsOfflineWeb(selectedRoutes(ROUTES, '/review'), undefined), true);
    assert.equal(needsOfflineWeb(selectedRoutes(ROUTES, '/lab'), undefined), false);
    assert.equal(needsOfflineWeb(ROUTES, 'replay-timeline'), false);
  });

  it('names the first two flags that share a port, whatever the host, and nothing when none do', () => {
    assert.deepEqual(
      clashingPorts([
        ['--web', 'http://localhost:3464'],
        ['--api', 'http://127.0.0.1:3001'],
        ['--offline-web', 'http://127.0.0.1:3464'],
      ]),
      { first: '--web', second: '--offline-web', port: '3464' },
    );
    assert.deepEqual(
      clashingPorts([
        ['--web', 'http://127.0.0.1:3464'],
        ['--api', 'http://127.0.0.1:3001'],
        ['--offline-web', 'http://127.0.0.1:3001'],
      ]),
      { first: '--api', second: '--offline-web', port: '3001' },
    );
    assert.equal(
      clashingPorts([
        ['--web', 'http://127.0.0.1:3464'],
        ['--api', 'http://127.0.0.1:3001'],
      ]),
      null,
    );
  });

  it('keeps every route when no filter is given', () => {
    assert.equal(selectedRoutes(ROUTES, null).length, ROUTES.length);
    assert.ok(ROUTES.length >= 12, `only ${ROUTES.length} route(s) are audited`);
  });

  it('matches a path with or without its query', () => {
    const editor = selectedRoutes(ROUTES, '/lab/spots/edit');
    assert.equal(editor.length, 1);
    assert.equal(editor[0].path, '/lab/spots/edit?from=fl-same-cards-under-the-gun');
    assert.deepEqual(
      selectedRoutes(ROUTES, '/lab/fl-same-cards-under-the-gun').map((route) => route.path),
      ['/lab/fl-same-cards-under-the-gun'],
    );
  });

  it('matches a full path with its query, and only that route', () => {
    assert.ok(selectedRoutes(ROUTES, '/play').length >= 3);
    assert.deepEqual(
      selectedRoutes(ROUTES, '/play?state=decision').map((route) => route.path),
      ['/play?state=decision'],
    );
  });

  it('matches nothing for an empty or unknown filter, which is not a pass', () => {
    assert.deepEqual(selectedRoutes(ROUTES, ''), []);
    assert.deepEqual(selectedRoutes(ROUTES, ' , '), []);
    assert.deepEqual(selectedRoutes(ROUTES, '/missing'), []);
  });

  it('matches a whole path, never a prefix of one', () => {
    assert.deepEqual(selectedRoutes(ROUTES, '/lab/fl'), []);
    assert.deepEqual(
      selectedRoutes(ROUTES, '/lab').map((route) => route.path),
      ['/lab'],
    );
  });
});

function scriptedPage({
  mountDuringWalk = false,
  reachOnRetry = false,
  busyFrom = Number.POSITIVE_INFINITY,
  inert = false,
  bannerAfterFirstTab = false,
} = {}) {
  const events = [];
  const settles = [];
  const root = { dataset: {} };
  const body = { tagName: 'BODY', parentElement: root, children: [] };
  root.children = [body];
  const button = (name) => ({
    tagName: 'BUTTON',
    id: name,
    textContent: name,
    dataset: {},
    parentElement: body,
    getAttribute: () => null,
  });
  const skip = button('Skip');
  const late = button('Late');
  body.children = mountDuringWalk ? [skip] : [skip, late];
  const controls = () => body.children.filter((element) => element.tagName === 'BUTTON');
  let focus = body;
  let settlements = 0;
  let presses = 0;
  const document = {
    documentElement: root,
    body,
    get activeElement() {
      return focus;
    },
    getElementById: () => null,
    querySelectorAll: () => body.children,
  };
  return {
    events,
    settles,
    goto() {
      events.push('navigate');
    },
    press(key) {
      assert.equal(key, 'Tab');
      events.push('tab');
      presses += 1;
      if (mountDuringWalk && !body.children.includes(late)) body.children.push(late);
      // A node mounted ahead of the first stop shifts every sibling index, so its DOM path changes.
      if (bannerAfterFirstTab && presses === 2) {
        body.children.unshift({ tagName: 'DIV', dataset: {}, parentElement: body, children: [] });
      }
      const canReach = !inert && (!reachOnRetry || settlements >= 2);
      const order = canReach ? controls() : [skip];
      focus = order[(order.indexOf(focus) + 1) % order.length];
    },
    evaluate(expression) {
      if (expression.includes('async function waitForSettledPaint')) {
        events.push('settle');
        settles.push(expression);
        settlements += 1;
        if (settlements >= busyFrom)
          throw new Error('content is still loading: section.prl-spot-editor__result');
        return true;
      }
      if (expression.includes('scrollTo')) {
        focus = body;
        return null;
      }
      if (expression === STAMP_FOCUSABLE) {
        events.push('stamp');
        for (const element of controls()) {
          if (element.dataset.prlKb !== undefined) continue;
          const next = String(Number(root.dataset.prlKbNext ?? '0') + 1);
          root.dataset.prlKbNext = next;
          element.dataset.prlKb = next;
        }
        return null;
      }
      if (expression === FOCUSABLE_SET) {
        return controls().map((element) => ({ path: element.id, stamp: element.dataset.prlKb ?? null }));
      }
      if (expression === FOCUS_STYLE) return { visible: true };
      if (expression === DESCRIBE_ACTIVE || expression === DESCRIBE_TAB_STOP) {
        return runInNewContext(expression, { document });
      }
      throw new Error(`unexpected evaluate: ${expression.slice(0, 60)}`);
    },
  };
}

test('a control focused before the census stamps it counts on the first walk', async () => {
  const page = scriptedPage({ mountDuringWalk: true });
  const reach = await auditFocusReach(page);
  assert.deepEqual(
    reach.stops.map(({ name }) => name),
    ['Skip', 'Late'],
  );
  assert.deepEqual(reach.misses, []);
  assert.equal(page.events.filter((event) => event === 'settle').length, 2);
  assert.equal(page.events.filter((event) => event === 'stamp').length, 2);
  assert.deepEqual(page.events.slice(0, 3), ['settle', 'stamp', 'tab']);
});

// The settle rule checks the viewport only through the width its source carries into the page.
test('each settle checks the viewport at the width the route override sets', async () => {
  const page = scriptedPage();
  await auditFocusReach(page);
  assert.equal(page.settles.length, 2);
  for (const source of page.settles) assert.equal(source, settledPaintSource(ROUTE_VIEWPORT.width));
});

test('the walk recognises its first stop by stamp after a mount shifts its DOM path', async () => {
  const page = scriptedPage({ bannerAfterFirstTab: true });
  const reach = await auditFocusReach(page);
  assert.equal(reach.cycled, true);
  assert.deepEqual(
    reach.stops.map(({ name }) => name),
    ['Skip', 'Late'],
  );
  assert.equal(page.events.filter((event) => event === 'tab').length, 3);
});

test('a control the walk missed is reported, not retried', async () => {
  const page = scriptedPage({ reachOnRetry: true });
  const reach = await auditFocusReach(page);
  assert.deepEqual(
    reach.misses.map(({ path }) => path),
    ['Late'],
  );
  assert.equal(page.events.filter((event) => event === 'settle').length, 2);
});

const logSince = (start) => ({
  warnings: auditLog.warnings.slice(start.warnings),
  record: auditLog.record.slice(start.record),
});
const logMark = () => ({ warnings: auditLog.warnings.length, record: auditLog.record.length });

test('the manual keyboard drive deals when "Deal a hand" is the only deal control (REGRESSION)', async () => {
  const label = 'Deal a hand';
  const decoys = ['Deal a hand later', 'deal a hand'];
  const pressed = [];
  let names = [...decoys, label, 'Stand up'];
  let inProgress = false;
  const activateByLabel = (pattern) => {
    const name = names.find((candidate) => pattern.test(candidate));
    if (name === undefined) return { activated: false };
    pressed.push(name);
    if (name === 'Stand up') names = ['Take seat 1'];
    if (name === 'Take seat 1') names = [...decoys, label];
    if (name === label) inProgress = true;
    return { activated: true, name };
  };
  const waitFor = (expression) => {
    const document = {
      body: { innerText: inProgress ? 'A hand is in progress.' : names.join('\n') },
      querySelectorAll: () => names.map((name) => ({ ...button(null, name), disabled: false })),
    };
    const ready = runInNewContext(expression, { document });
    assert.equal(ready, true, `the wait did not recognise ${document.body.innerText}`);
    return ready;
  };
  const mark = logMark();
  await playManualStepsByKeyboard(activateByLabel, waitFor);
  assert.deepEqual(pressed, ['Stand up', 'Take seat 1', label]);
  assert.deepEqual(logSince(mark).record.at(-1), {
    level: 'pass',
    label: 'Private table: "Deal a hand", pressed with Enter, dealt a hand',
    detail: '',
  });
});

test('a narrowed run puts the skipped journeys in the Summary and the --json record', () => {
  const mark = logMark();
  assert.equal(journeysSkippedFor(null), false);
  assert.deepEqual(logSince(mark), { warnings: [], record: [] });
  assert.equal(journeysSkippedFor('/lab'), true);
  const { warnings, record } = logSince(mark);
  assert.deepEqual(warnings, ['Cross-route journeys — NOT run: --routes /lab narrowed this run']);
  assert.deepEqual(record, [
    { level: 'warn', label: 'Cross-route journeys', detail: 'NOT run: --routes /lab narrowed this run' },
  ]);
});

test('a visible control that Tab cannot focus is a miss', async () => {
  const page = scriptedPage({ inert: true });
  const reach = await auditFocusReach(page);
  assert.deepEqual(
    reach.misses.map(({ path }) => path),
    ['Late'],
  );
  assert.equal(reach.cycled, true);
  assert.equal(page.events.filter((event) => event === 'settle').length, 2);
});

test('a control that mounts during the walk and Tab cannot reach is still a miss', async () => {
  const page = scriptedPage({ mountDuringWalk: true, inert: true });
  const reach = await auditFocusReach(page);
  assert.deepEqual(
    reach.misses.map(({ path }) => path),
    ['Late'],
  );
});

test('a completed walk fails if the page became busy while Tab was moving', async () => {
  const page = scriptedPage({ busyFrom: 2 });
  await assert.rejects(auditFocusReach(page), /content is still loading: section\.prl-spot-editor__result/u);
  assert.equal(page.events.at(-1), 'settle');
});

test('the route audit names the busy region and never starts a Tab walk when settlement fails', async () => {
  const page = scriptedPage({ busyFrom: 1 });
  await assert.rejects(
    auditRoute(page, { title: 'Fixture', path: '/fixture' }),
    /content is still loading: section\.prl-spot-editor__result/u,
  );
  assert.deepEqual(page.events, ['navigate', 'settle']);
});

test('the route audit waits for each extra before continuing', async () => {
  const page = scriptedPage();
  const calls = [];
  const extra =
    (name) =>
    async (...args) => {
      calls.push([name, 'start', ...args]);
      await new Promise((resolve) => setImmediate(resolve));
      calls.push([name, 'finish']);
    };
  const route = {
    title: 'Fixture',
    path: '/fixture',
    extra: [extra('first'), extra('second')],
  };
  await auditRoute(page, route);
  assert.deepEqual(calls, [
    ['first', 'start', page, route],
    ['first', 'finish'],
    ['second', 'start', page, route],
    ['second', 'finish'],
  ]);
});

test('the route audits run under reduced motion, which is cleared even when one throws', async () => {
  const sent = [];
  const page = { send: async (method, params) => sent.push([method, params]) };
  const reduce = [
    'Emulation.setEmulatedMedia',
    { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] },
  ];
  const clear = ['Emulation.setEmulatedMedia', { features: [] }];
  assert.equal(
    await withReducedMotion(page, () => {
      assert.deepEqual(sent, [reduce]);
      return 'audited';
    }),
    'audited',
  );
  assert.deepEqual(sent, [reduce, clear]);
  sent.length = 0;
  await assert.rejects(
    withReducedMotion(page, () => {
      throw new Error('route failed');
    }),
    /route failed/u,
  );
  assert.deepEqual(sent, [reduce, clear]);
});

test('the gate clears the route loop’s reduced-motion setting before the journeys', () => {
  const source = readFileSync(new URL('./keyboard-audit.mjs', import.meta.url), 'utf8');
  const wrapped = source.indexOf('await withReducedMotion(page, async () => {');
  assert.notEqual(wrapped, -1, 'the route loop no longer runs under reduced motion');
  const routeLoop = source.indexOf('await auditRoute(page, route);', wrapped);
  const journeys = source.indexOf('if (journeysSkippedFor(ROUTE_LIST)) return;', wrapped);
  const closed = source.indexOf('});', routeLoop);
  assert.ok(
    routeLoop > wrapped && closed < journeys,
    'the route loop must clear its motion setting before the journeys',
  );
});

describe('closing the entry notice', () => {
  const closed = { open: false, closed: '1' };

  it('names an open notice, a missing marker and the wrong next stop', () => {
    assert.equal(
      noticeClosedVerdict({ open: true, closed: null }, 'Skip to main content'),
      'the notice is still open',
    );
    assert.equal(
      noticeClosedVerdict({ open: false, closed: null }, 'Skip to main content'),
      'the closed marker is null, not 1',
    );
    assert.equal(noticeClosedVerdict(closed, 'Carry on'), 'the next Tab landed on "Carry on"');
    assert.equal(noticeClosedVerdict(closed, 'Skip to main content'), null);
  });

  it('checks the scroll lock before inert, height and movement', () => {
    const released = { locked: false, inert: [], tall: true, moved: true };
    assert.equal(noticeReleasedVerdict(released), null);
    assert.equal(
      noticeReleasedVerdict({ ...released, locked: true, inert: ['.prl-app'], tall: false, moved: false }),
      'data-notice-open is still set',
    );
    assert.equal(
      noticeReleasedVerdict({ ...released, inert: ['.prl-skip-link', '.prl-app'] }),
      'still inert: .prl-skip-link, .prl-app',
    );
    assert.equal(
      noticeReleasedVerdict({ ...released, tall: false, moved: false }),
      'the page is not taller than the viewport, so scrolling was not exercised',
    );
    assert.equal(noticeReleasedVerdict({ ...released, moved: false }), 'the document did not scroll');
  });

  it('measures movement with a wheel, which overflow:hidden can refuse', async () => {
    assert.equal(NOTICE_RELEASE_PROBE.includes('scrollTo('), false);
    const sent = [];
    const pageFor = (tops) => {
      let read = 0;
      return {
        sent,
        evaluate: (expression) => {
          if (expression === NOTICE_RELEASE_PROBE) {
            return { locked: false, inert: [], tall: true, scrollTop: 0 };
          }
          if (String(expression).includes('scrollTop')) return tops[Math.min(read++, tops.length - 1)];
          return null;
        },
        send: (method, params) => {
          sent.push([method, params.type]);
        },
      };
    };
    sent.length = 0;
    const moved = await readNoticeRelease(pageFor([240]), 1440);
    assert.deepEqual(sent, [['Input.dispatchMouseEvent', 'mouseWheel']]);
    assert.equal(moved.moved, true);
    sent.length = 0;
    const held = await readNoticeRelease(pageFor([0, 0, 0, 0, 0, 0, 0, 0]), 390);
    assert.equal(held.moved, false);
    assert.deepEqual(sent, [['Input.dispatchMouseEvent', 'mouseWheel']]);
  });
});

describe('the background-inert probe', () => {
  const documentFor = (found) => ({
    querySelector(selector) {
      if (!Object.hasOwn(found, selector)) return null;
      const inert = found[selector];
      if (inert === null) return null;
      return { closest: (wanted) => (wanted === '[inert]' && inert ? { inert: true } : null) };
    },
  });

  it('is true only when the skip link and the page are both inert', () => {
    const probe = (found) => runInNewContext(NOTICE_BACKGROUND_INERT, { document: documentFor(found) });
    const both = { '.prl-skip-link': true, '.prl-app': true };
    assert.equal(probe(both), true);
    assert.equal(probe({ ...both, '.prl-skip-link': false }), false);
    assert.equal(probe({ ...both, '.prl-app': false }), false);
    assert.equal(probe({ ...both, '.prl-skip-link': null }), false);
    assert.equal(probe({ ...both, '.prl-app': null }), false);
  });
});

describe('a narrowed keyboard run says it did not open the notice', () => {
  it('is quiet for the full run and for the entry-notice journey', () => {
    assert.equal(entryNoticeSkipLine(null, null), null);
    assert.equal(entryNoticeSkipLine('entry-notice', null), null);
    assert.equal(entryNoticeSkipLine('entry-notice', '/'), null);
  });

  it('names --journey, --routes, or both', () => {
    assert.equal(entryNoticeSkipLine('table', null), 'skip entry notice: --journey table does not open it');
    assert.equal(entryNoticeSkipLine(null, '/play'), 'skip entry notice: --routes /play does not open it');
    assert.equal(
      entryNoticeSkipLine('table', '/play'),
      'skip entry notice: --journey table and --routes /play do not open it',
    );
  });
});

describe('Shift+Tab from the notice title', () => {
  const trapped = { taken: true, landed: 'Leave', inside: true };

  it('passes only when the notice took the key and focus is on Leave inside it', () => {
    assert.equal(shiftTabVerdict(trapped), null);
    assert.match(shiftTabVerdict({ ...trapped, taken: false }), /did not take Shift\+Tab/u);
    assert.match(shiftTabVerdict({ ...trapped, taken: null }), /did not take Shift\+Tab/u);
    assert.match(shiftTabVerdict({ ...trapped, landed: 'Carry on' }), /landed on "Carry on"/u);
    assert.match(shiftTabVerdict({ ...trapped, inside: false }), /landed on "Leave"/u);
  });
});

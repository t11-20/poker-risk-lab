#!/usr/bin/env node
/**
 * The pure half of `scripts/csp-negative-control.mjs`. The matcher is shown reports Chrome 151 really
 * produced and must refuse those from the wrong case or an unrelated directive.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  attackMarkup,
  buildVerdict,
  CASES,
  EVENT_HANDLER_ELEMENT_ID,
  injectAttackMarkup,
  matchesViolation,
  parseArgs,
  policyShape,
  WRONG_NONCE,
} from './csp-negative-control.mjs';

const REAL_NONCE = 'krFOO6/YxWTzC8Ndhu+cig==';
const REMOTE_URL = 'http://127.0.0.1:62081/injected.js';

/** Captured verbatim from Chrome 151.0.7922.170 against `next start` with the production policy. */
const REAL_REPORTS = {
  inline: {
    effectiveDirective: 'script-src-elem',
    violatedDirective: 'script-src-elem',
    blockedURI: 'inline',
    lineNumber: 16,
    sample: '',
  },
  eventHandler: {
    effectiveDirective: 'script-src-attr',
    violatedDirective: 'script-src-attr',
    blockedURI: 'inline',
    lineNumber: 1,
    sample: '',
  },
  evaluation: {
    effectiveDirective: 'script-src',
    violatedDirective: 'script-src',
    blockedURI: 'eval',
    lineNumber: 13,
    sample: '',
  },
  remote: {
    effectiveDirective: 'script-src-elem',
    violatedDirective: 'script-src-elem',
    blockedURI: REMOTE_URL,
    lineNumber: 0,
    sample: '',
  },
};

const caseById = (id) => {
  const found = CASES.find((entry) => entry.id === id);
  assert.ok(found !== undefined, `no case with id ${id}`);
  return found;
};

const expectationFor = (id, blockedUri) => {
  const testCase = caseById(id);
  return { directives: testCase.directives, blockedUri: blockedUri ?? testCase.blockedUri };
};

test('matchesViolation fires on the real report for each case', () => {
  assert.equal(matchesViolation(REAL_REPORTS.inline, expectationFor('inline-no-nonce')), true);
  assert.equal(matchesViolation(REAL_REPORTS.inline, expectationFor('inline-wrong-nonce')), true);
  assert.equal(matchesViolation(REAL_REPORTS.eventHandler, expectationFor('event-handler-attribute')), true);
  assert.equal(matchesViolation(REAL_REPORTS.evaluation, expectationFor('eval')), true);
  assert.equal(matchesViolation(REAL_REPORTS.remote, expectationFor('remote-script', REMOTE_URL)), true);
});

test('matchesViolation does NOT fire on an unrelated violation', () => {
  // An off-policy image: a real violation unrelated to any injection.
  const unrelated = {
    effectiveDirective: 'img-src',
    violatedDirective: 'img-src',
    blockedURI: 'https://example.com/x.png',
  };
  for (const testCase of CASES) {
    const expectation = { directives: testCase.directives, blockedUri: testCase.blockedUri ?? REMOTE_URL };
    assert.equal(
      matchesViolation(unrelated, expectation),
      false,
      `${testCase.id} accepted an img-src report`,
    );
  }
});

test('matchesViolation does not let one case be satisfied by another case evidence', () => {
  // Both are `script-src` on CSP3. Only `blockedURI` stops the eval case passing on the inline one.
  assert.equal(matchesViolation(REAL_REPORTS.evaluation, expectationFor('inline-no-nonce')), false);
  assert.equal(matchesViolation(REAL_REPORTS.inline, expectationFor('eval')), false);
  assert.equal(matchesViolation(REAL_REPORTS.eventHandler, expectationFor('inline-no-nonce')), false);
  assert.equal(matchesViolation(REAL_REPORTS.inline, expectationFor('event-handler-attribute')), false);
  assert.equal(
    matchesViolation(
      { effectiveDirective: 'script-src-elem', blockedURI: 'http://127.0.0.1:1/other.js' },
      expectationFor('remote-script', REMOTE_URL),
    ),
    false,
  );
});

test('matchesViolation accepts the CSP Level 2 report shape', () => {
  // A CSP2 `violatedDirective` may carry its source list. Only the name is compared.
  assert.equal(
    matchesViolation(
      { violatedDirective: "script-src 'self' 'nonce-abc'", blockedURI: 'inline' },
      expectationFor('inline-no-nonce'),
    ),
    true,
  );
});

test('matchesViolation refuses anything that is not a report', () => {
  for (const value of [null, undefined, 'script-src', 42, []]) {
    assert.equal(matchesViolation(value, expectationFor('eval')), false);
  }
  assert.equal(matchesViolation({ blockedURI: 'eval' }, expectationFor('eval')), false);
});

test('every case is distinct, named, and attributable', () => {
  assert.equal(new Set(CASES.map((entry) => entry.id)).size, CASES.length);
  assert.equal(new Set(CASES.map((entry) => entry.flag)).size, CASES.length);
  for (const testCase of CASES) {
    assert.ok(testCase.directives.length > 0, `${testCase.id} names no directive`);
    assert.ok(testCase.title.length > 0, `${testCase.id} has no title`);
  }
  assert.deepEqual(
    CASES.filter((entry) => entry.blockedUri === null).map((entry) => entry.id),
    ['remote-script'],
  );
});

test('every case that the markup is responsible for actually appears in the markup', () => {
  const markup = attackMarkup({ nonce: REAL_NONCE, remoteScriptUrl: REMOTE_URL });
  // The remote case's flag is set by the disallowed origin's body, so it is the named exception.
  for (const testCase of CASES) {
    if (testCase.id === 'remote-script') {
      assert.ok(markup.includes(REMOTE_URL), 'the remote case has no <script src> in the markup');
      continue;
    }
    assert.ok(markup.includes(testCase.flag), `${testCase.id} declares ${testCase.flag} and nothing sets it`);
  }
});

test('attackMarkup stamps the real nonce on the probe and nothing else', () => {
  const markup = attackMarkup({ nonce: REAL_NONCE, remoteScriptUrl: REMOTE_URL });
  assert.equal(markup.split(REAL_NONCE).length - 1, 1, 'the real nonce appears more than once');
  assert.ok(markup.includes(`<script nonce="${REAL_NONCE}">`));
  assert.ok(markup.includes(`<script nonce="${WRONG_NONCE}">`));
  assert.ok(markup.includes('<script>window.__prlCspInlineNoNonceRan = true;</script>'));
  assert.ok(markup.includes(`id="${EVENT_HANDLER_ELEMENT_ID}"`));
  assert.ok(markup.includes('onclick="window.__prlCspEventHandlerRan = true"'));
});

test('attackMarkup produces balanced script elements', () => {
  const markup = attackMarkup({ nonce: REAL_NONCE, remoteScriptUrl: REMOTE_URL });
  // A `</script>` inside an inline body would end the element early.
  assert.equal((markup.match(/<script\b/g) ?? []).length, (markup.match(/<\/script>/g) ?? []).length);
  assert.equal((markup.match(/<script\b/g) ?? []).length, 4);
});

test('attackMarkup refuses to run without a real nonce', () => {
  assert.throws(() => attackMarkup({ nonce: '', remoteScriptUrl: REMOTE_URL }), /carried no CSP nonce/);
  assert.throws(() => attackMarkup({ nonce: null, remoteScriptUrl: REMOTE_URL }), /carried no CSP nonce/);
});

test('attackMarkup refuses when the deployment nonce IS the wrong nonce', () => {
  assert.throws(() => attackMarkup({ nonce: WRONG_NONCE, remoteScriptUrl: REMOTE_URL }), /static nonce/);
});

test('the wrong nonce is well-formed and is not the real one', () => {
  assert.notEqual(WRONG_NONCE, REAL_NONCE);
  assert.match(WRONG_NONCE, /^[A-Za-z0-9+/]+={0,2}$/);
});

test('injectAttackMarkup splices before the last </body> and changes nothing else', () => {
  const html = '<!doctype html><html><body><p>hello</p></body></html>';
  const out = injectAttackMarkup(html, '<b>X</b>');
  assert.ok(out.includes('<p>hello</p>'));
  assert.ok(out.indexOf('<b>X</b>') < out.indexOf('</body>'));
  assert.ok(out.indexOf('<b>X</b>') > out.indexOf('<p>hello</p>'));
  assert.ok(out.endsWith('</body></html>'));
});

test('injectAttackMarkup uses the LAST </body>, not the first', () => {
  const html = '<body><code>&lt;/body&gt;</code>x</body>y</body></html>';
  const out = injectAttackMarkup(html, 'MARK');
  assert.equal(out.lastIndexOf('MARK') < out.lastIndexOf('</body>'), true);
  assert.equal(out.split('MARK').length - 1, 1);
  assert.ok(/MARK\n<\/body><\/html>$/.test(out));
});

test('injectAttackMarkup THROWS rather than returning the document unchanged', () => {
  assert.throws(() => injectAttackMarkup('<p>no body element here</p>', 'MARK'), /no <\/body>/);
});

const passEntry = (kind) => ({ level: 'pass', kind, label: 'x', detail: '' });
const failEntry = (kind) => ({ level: 'fail', kind, label: 'x', detail: 'y' });

test('buildVerdict passes only with a negative control AND a positive control AND no failure', () => {
  const verdict = buildVerdict([passEntry('negative'), passEntry('positive')]);
  assert.equal(verdict.passed, true);
  assert.equal(verdict.exitCode, 0);
  assert.equal(verdict.negativeControls, 1);
  assert.equal(verdict.positiveControls, 1);
  assert.deepEqual(verdict.reasons, []);
});

test('buildVerdict fails on any failure', () => {
  const verdict = buildVerdict([passEntry('negative'), passEntry('positive'), failEntry('negative')]);
  assert.equal(verdict.passed, false);
  assert.equal(verdict.exitCode, 1);
  assert.equal(verdict.failed, 1);
  assert.match(verdict.reasons.join(' '), /1 check\(s\) failed/);
});

test('buildVerdict fails when nothing was injected, even with zero failures', () => {
  // A run that fell over before it attacked anything.
  const verdict = buildVerdict([passEntry('positive')]);
  assert.equal(verdict.passed, false);
  assert.equal(verdict.exitCode, 1);
  assert.match(verdict.reasons.join(' '), /no injection was ever refused/);
});

test('buildVerdict fails when the positive control never ran', () => {
  const verdict = buildVerdict([passEntry('negative')]);
  assert.equal(verdict.passed, false);
  assert.match(verdict.reasons.join(' '), /a dead page would have passed/);
});

test('buildVerdict fails on an empty record with both reasons [empty subject: verdict]', () => {
  const verdict = buildVerdict([]);
  assert.equal(verdict.passed, false);
  assert.equal(verdict.exitCode, 1);
  assert.equal(verdict.reasons.length, 2);
});

test('buildVerdict ignores context notes', () => {
  const verdict = buildVerdict([
    { level: 'note', kind: 'context', label: 'policy', detail: '' },
    passEntry('negative'),
    passEntry('positive'),
  ]);
  assert.equal(verdict.passes, 2);
  assert.equal(verdict.passed, true);
});

test('parseArgs defaults', () => {
  const options = parseArgs([]);
  assert.equal(options.route, '/');
  assert.equal(options.start, false);
  assert.equal(options.withApi, false);
  assert.equal(options.headful, false);
  assert.equal(options.out, null);
  assert.equal(options.help, false);
  assert.equal(options.readyTimeoutSeconds, 120);
});

test('parseArgs reads GNU long options with space-separated values', () => {
  const options = parseArgs([
    '--base-url',
    'http://example.test:4000',
    '--api-url',
    'http://example.test:4001',
    '--route',
    '/learn',
    '--ready-timeout',
    '30',
    '--out',
    'report.json',
  ]);
  assert.equal(options.baseUrl, 'http://example.test:4000');
  assert.equal(options.apiUrl, 'http://example.test:4001');
  assert.equal(options.route, '/learn');
  assert.equal(options.readyTimeoutSeconds, 30);
  assert.equal(options.out, 'report.json');
});

test('parseArgs boolean flags take no value', () => {
  const options = parseArgs(['--start', '--with-api', '--headful']);
  assert.equal(options.start, true);
  assert.equal(options.withApi, true);
  assert.equal(options.headful, true);
});

test('parseArgs treats --json and --out as one option', () => {
  assert.equal(parseArgs(['--json', 'a.json']).out, 'a.json');
  assert.equal(parseArgs(['--out', 'b.json']).out, 'b.json');
});

test('parseArgs absorbs the -- that pnpm passes through', () => {
  const options = parseArgs(['--', '--headful']);
  assert.equal(options.headful, true);
});

test('parseArgs accepts both spellings of help', () => {
  assert.equal(parseArgs(['-h']).help, true);
  assert.equal(parseArgs(['--help']).help, true);
});

test('parseArgs throws the REASON, not "invalid"', () => {
  assert.throws(() => parseArgs(['--nope']), /^Error: unknown option --nope \(try --help\)$/);
  assert.throws(() => parseArgs(['--base-url']), /--base-url needs a value/);
  assert.throws(() => parseArgs(['--route', 'learn']), /must be a path beginning with "\/", not learn/);
  assert.throws(() => parseArgs(['--ready-timeout', '0']), /positive whole number of seconds/);
  assert.throws(() => parseArgs(['--ready-timeout', 'soon']), /positive whole number of seconds/);
  assert.throws(() => parseArgs(['--with-api']), /only means anything with --start/);
});

test('policyShape blanks every nonce and nothing else', () => {
  const policy = (nonce, rest) => `default-src 'self'; script-src 'nonce-${nonce}' ${rest}`;
  const one = policy('aaa+bb==', "'self'");
  const two = policy('ccc/dd==', "'self'");
  assert.equal(policyShape(one), policyShape(two));
  assert.equal(policyShape(one), "default-src 'self'; script-src 'nonce-*' 'self'");
  assert.equal(policyShape("script-src 'nonce-aaa' 'nonce-bbb'"), "script-src 'nonce-*' 'nonce-*'");
  assert.notEqual(policyShape(one), policyShape(policy('aaa+bb==', "'unsafe-eval'")));
  const plain = "default-src 'self'";
  assert.equal(policyShape(plain), plain);
  assert.equal(policyShape(null), '');
  assert.equal(policyShape(undefined), '');
  assert.equal(policyShape(''), '');
});

test('a constant or an identity stand-in fails the nonce comparison', () => {
  const samples = [
    "script-src 'nonce-aaa' 'self'",
    "script-src 'nonce-bbb' 'self'",
    "script-src 'nonce-aaa' 'unsafe-eval'",
    "default-src 'self'",
    null,
    '',
  ];
  const shaped = samples.map((sample) => policyShape(sample));
  const agrees = (standIn) => samples.every((sample, index) => standIn(sample) === shaped[index]);
  assert.equal(agrees(policyShape), true, 'the real function is the oracle');
  assert.equal(
    agrees(() => shaped[0]),
    false,
    'a constant return matches policies that differ',
  );
  assert.equal(
    agrees((sample) => sample ?? ''),
    false,
    'leaving the nonce in place keeps two responses of one policy apart',
  );
});

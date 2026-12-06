#!/usr/bin/env node
/**
 * Negative control for pass 3 of `scripts/check-contrast.mjs`. `#55606f` on `#f5f7f9` is 5.95:1, but
 * the card sits on `#e8edf1` under `opacity: 0.8`, which paints 3.86:1. Only compositing sees it.
 * These are the poker table's own tokens. At opacity 1 the gate must pass, at 0.8 it must fail.
 * Without a browser every test that drives one skips by name.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { measurePage, paintProblems, readPaintSample, waitForSettledPaint } from './check-contrast.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const GATE = resolve(HERE, 'check-contrast.mjs');

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter((path) => typeof path === 'string' && path !== '');

const CHROME = CHROME_CANDIDATES.find((path) => existsSync(path));
const chromeSkip =
  CHROME === undefined
    ? 'no Chrome on this machine, so the painted layer cannot be driven — set CHROME_PATH'
    : false;

const INK = '#55606f'; // --prl-text-muted, light theme
const CARD = '#f5f7f9'; // --prl-surface-page, light theme
const GROUND = '#e8edf1'; // a ground a step darker than the card, as a seat plate lies on
const FADE = 0.8;
const PLATE = '#1e5c40'; // --prl-accent-fill, light theme: a primary button's `::before` plate
// Long enough that its unclipped glyph rects run far past the button, as on /legends.
const HIDDEN = 'High-Variance Tournament Aggressor, educational setting';

function contrastOf(foreground, background) {
  const channel = (hex, at) => Number.parseInt(hex.slice(at, at + 2), 16);
  const toLinear = (value) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = (hex) =>
    0.2126 * toLinear(channel(hex, 1)) +
    0.7152 * toLinear(channel(hex, 3)) +
    0.0722 * toLinear(channel(hex, 5));
  const a = luminance(foreground);
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/**
 * Over twenty text lines, because pass 3 refuses a barely swept page, and padded so the probe finds a
 * glyph-free point. The two themes differ, as the gate checks the theme it measured.
 */
function fixture(opacity, plate = null) {
  const rows = Array.from(
    { length: 24 },
    (_, i) => `<p class="label">Seat ${i + 1} &mdash; stack 1,000, in front 35, folded</p>`,
  ).join('\n      ');
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>composited contrast fixture</title>
    <style>
      :root { --prl-surface-page: ${CARD}; color-scheme: dark; }
      :root[data-theme="light"] { --prl-surface-page: ${GROUND}; color-scheme: light; }
      html, body { margin: 0; padding: 0; background: ${GROUND}; }
      main { padding: 40px; }
      .card {
        max-width: 720px;
        padding: 32px 32px 48px;
        background: ${CARD};
        opacity: ${opacity};
      }
      .label { margin: 0 0 14px; padding: 0; color: ${INK}; font: 500 12px/1.6 system-ui, sans-serif; }
      .btn { position: relative; isolation: isolate; display: inline-block; margin: 0 0 24px;
        padding: 12px 24px; color: #ffffff; font: 600 16px/1.2 system-ui, sans-serif; }
      .btn::before { content: ""; position: absolute; z-index: -1; inset: 0;
        ${plate === 'half' ? 'right: 50%;' : ''} background-color: ${PLATE}; }
      .hidden { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden;
        clip-path: inset(50%); white-space: nowrap; }
    </style>
  </head>
  <body>
    <main id="prl-main">
      <h1 class="label">Folded seats, faded</h1>
      ${plate === null ? '' : `<a class="btn" href="#">Play this style<span class="hidden">: ${HIDDEN}</span></a>`}
      <div class="card">
      ${rows}
      </div>
    </main>
    <script>document.getElementById('prl-main')['__reactFiber$audit'] = 1;</script>
  </body>
</html>`;
}

async function withFixtureServer(opacity, run, plate = null, body = fixture(opacity, plate)) {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(body);
  });
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  const { port } = server.address();
  try {
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((closed) => server.close(closed));
  }
}

function runGate(baseUrl) {
  return new Promise((done, fail) => {
    const child = spawn(
      process.execPath,
      [GATE, '--no-start', '--base-url', baseUrl, '--routes', '/fixture'],
      { env: { ...process.env, NO_COLOR: '1' }, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      output += chunk.toString();
    });
    child.on('error', fail);
    child.on('exit', (code) => done({ code, output }));
  });
}

test('the pairing this fixture is built from passes on its own — the composite is the only defect', () => {
  // Otherwise this is an ordinary contrast failure that passes 1 and 2 already catch.
  assert.ok(contrastOf(INK, CARD) > 4.5, `${INK} on ${CARD} is ${contrastOf(INK, CARD).toFixed(2)}:1`);
  assert.equal(contrastOf(INK, CARD).toFixed(2), '5.95');
});

test('PASS 3 passes the same fixture when nothing is faded', {
  skip: chromeSkip,
  timeout: 240_000,
}, async () => {
  const { output } = await withFixtureServer(1, runGate);
  assert.match(output, /PASS {2}painted layer/, output.slice(-3000));
  assert.doesNotMatch(output, /needs 4\.5:1/, output.slice(-3000));
});

test('PASS 3 refuses an opacity that no token pair can see, and prints the composited ratio', {
  skip: chromeSkip,
  timeout: 240_000,
}, async () => {
  const { code, output } = await withFixtureServer(FADE, runGate);
  assert.equal(code, 1, output.slice(-3000));
  assert.match(output, /FAIL {2}painted layer/, output.slice(-3000));
  // Composited in gamma-encoded sRGB, as a browser does: #727c89 on #f2f5f7. Interpolating
  // luminances instead gives 3.10:1.
  assert.match(output, /3\.86:1 needs 4\.5:1/, output.slice(-3000));
  assert.match(output, /label/, output.slice(-3000));
});

test('PASS 3 reads a full fill plate as full when the label carries a visually hidden suffix', {
  skip: chromeSkip,
  timeout: 240_000,
}, async () => {
  const { output } = await withFixtureServer(1, runGate, 'full');
  assert.match(output, /PASS {2}painted layer/, output.slice(-3000));
  assert.doesNotMatch(output, /gradient\/partial/, output.slice(-3000));
});

test('PASS 3 still takes the ground under a plate that covers half the visible label', {
  skip: chromeSkip,
  timeout: 240_000,
}, async () => {
  const { code, output } = await withFixtureServer(1, runGate, 'half');
  assert.equal(code, 1, output.slice(-3000));
  assert.match(
    output,
    /"Play this style".*#ffffff on #e8edf1 {2}\[1 gradient\/partial layer/,
    output.slice(-3000),
  );
});

// Skipped without Chrome, where the same refusal comes from a browser that never started, not the page.
test('PASS 3 refuses a sweep that composited no text, rather than passing over nothing [empty subject: run]', {
  skip: chromeSkip,
  timeout: 240_000,
}, async () => {
  const empty =
    '<!doctype html><html lang="en"><head><title>empty</title></head><body>' +
    '<main id="prl-main"></main><script>document.getElementById("prl-main")["__reactFiber$audit"]=1</script>' +
    '</body></html>';
  const { code, output } = await withFixtureServer(1, runGate, null, empty);
  assert.equal(code, 1, output.slice(-3000));
  assert.doesNotMatch(output, /the painted layer could not be measured/, output.slice(-3000));
  assert.match(output, /[1-9]\d* page\(s\), 0 text element\(s\) composited/, output.slice(-3000));
  assert.match(output, /no text was composited at all - the sweep found nothing/, output.slice(-3000));
});

const width = 1440;
const settled = {
  innerWidth: width,
  clientWidth: width,
  scrollWidth: width,
  widthSum: 2400,
  rootFontSize: 16,
  fonts: 'loaded',
  hydrated: true,
  animations: 0,
  busy: null,
  editorLoading: false,
};
const busyName = 'section.prl-spot-editor__result';

for (const [field, value, diagnostic] of [
  ['innerWidth', 1920, 'viewport is 1920px, asked for 1440px'],
  ['fonts', 'loading', 'fonts are loading'],
  ['hydrated', false, 'the page has not hydrated'],
  ['animations', 1, '1 animation(s) still running or pending'],
  ['busy', busyName, 'content is still loading: section.prl-spot-editor__result'],
  ['editorLoading', true, 'the spot editor is still loading its saved library'],
]) {
  test(`a still frame with ${field}=${value} cannot be scored`, () => {
    assert.deepEqual(paintProblems({ ...settled, [field]: value }, width), [diagnostic]);
    assert.deepEqual(paintProblems(settled, width), []);
  });
}

function playSamples(samples, limits = { frames: samples.length, deadlineMs: 1000 }) {
  const events = [];
  let tick = 0;
  const result = waitForSettledPaint(
    () => {
      events.push(`read ${tick}`);
      return samples[tick];
    },
    () => {
      tick += 1;
      events.push(`frame ${tick}`);
      return true;
    },
    width,
    limits,
    () => {
      events.push(`score ${tick}`);
      return tick;
    },
    () => tick * 16,
  );
  return { events, result };
}

test('scoring needs three quiet samples and runs in the last sample’s frame', async () => {
  const { events, result } = playSamples([settled, settled, settled]);
  assert.equal(await result, 2);
  assert.deepEqual(events, ['read 0', 'frame 1', 'read 1', 'frame 2', 'read 2', 'score 2']);
});

test('a late colour transition invalidates the first quiet pair', async () => {
  const animated = { ...settled, animations: 1 };
  const { result } = playSamples([settled, settled, animated, animated, settled, settled, settled]);
  assert.equal(await result, 6);
});

for (const [field, value] of [
  ['clientWidth', 1400],
  ['scrollWidth', 1500],
  ['widthSum', 2300],
  ['rootFontSize', 20],
]) {
  test(`a change in ${field} restarts the count of quiet frames`, async () => {
    const moved = { ...settled, [field]: value };
    const { result } = playSamples([settled, settled, moved, moved, moved]);
    assert.equal(await result, 4);
  });
}

test('the deadline refuses a permanently busy page and names the placeholder', async () => {
  const busy = { ...settled, busy: busyName };
  const { result, events } = playSamples(Array(8).fill(busy), { frames: 8, deadlineMs: 20 });
  await assert.rejects(result, /content is still loading: section\.prl-spot-editor__result/u);
  assert.deepEqual(events, ['read 0', 'frame 1', 'read 1', 'frame 2']);
});

test('the frame cap refuses geometry that never settles', async () => {
  const { result, events } = playSamples([settled, { ...settled, widthSum: 1800 }]);
  await assert.rejects(result, /layout moved between frames/u);
  assert.deepEqual(events, ['read 0', 'frame 1', 'read 1']);
});

test('a stopped frame clock cannot hold the wait open', async () => {
  const events = [];
  await assert.rejects(
    waitForSettledPaint(
      () => settled,
      (remaining) => {
        events.push(remaining);
        return false;
      },
      width,
      { frames: 5, deadlineMs: 40 },
      () => assert.fail('scored without a frame'),
      () => 0,
    ),
    /waiting for a confirming frame/u,
  );
  assert.deepEqual(events, [40]);
});

function browserPage(initial, stepMs = 16) {
  const events = [];
  let tick = 0;
  const frame = () => initial[tick] ?? initial.at(-1);
  const dataset = {};
  const details = { open: false };
  const busy = {
    id: '',
    tagName: 'SECTION',
    getAttribute: (name) => (name === 'class' ? 'prl-spot-editor__result' : 'true'),
  };
  const main = {
    __reactFiber$audit: 1,
    getAttribute: () => null,
    querySelector(selector) {
      if (selector === '[aria-busy="true"]') return frame().busy ? busy : null;
      if (selector === '.prl-spot-editor__bar button[aria-disabled="true"]') {
        return frame().editorLoading ? {} : null;
      }
      throw new Error(`unexpected selector ${selector}`);
    },
  };
  const document = {
    documentElement: { clientWidth: width, scrollWidth: width, dataset },
    body: {
      querySelectorAll() {
        events.push(`read ${tick} ${dataset.theme} ${details.open}`);
        return [{ getBoundingClientRect: () => ({ width: frame().widthSum }) }];
      },
    },
    fonts: { status: 'loaded' },
    getElementById: (id) => (id === 'prl-main' ? main : null),
    getAnimations: () => frame().animations ?? [],
    querySelectorAll: () => (tick >= 2 && !details.open ? [details] : []),
  };
  const window = {
    innerWidth: width,
    get __prlContrast() {
      events.push(`walk ${tick}`);
      throw new Error('walker started');
    },
  };
  const context = {
    document,
    window,
    getComputedStyle: () => ({ fontSize: '16px' }),
    performance: { now: () => tick * stepMs },
    requestAnimationFrame(callback) {
      queueMicrotask(() => {
        tick += 1;
        events.push(`frame ${tick}`);
        callback();
      });
    },
    setTimeout: () => 1,
    clearTimeout: () => undefined,
  };
  return {
    events,
    goto() {
      events.push('goto');
    },
    evaluate(source) {
      return runInNewContext(source, context);
    },
  };
}

test('measurePage applies theme, opens late disclosures, and walks in the last quiet frame', async () => {
  const ready = { widthSum: 220 };
  const page = browserPage([
    { widthSum: 110, busy: true, editorLoading: true },
    { widthSum: 110, editorLoading: true },
    { ...ready, animations: [{ pending: true, playState: 'paused' }] },
    ready,
    ready,
    ready,
  ]);
  const failures = [];
  await measurePage(page, '/fixture', 'fixture', 'dark', failures, {});
  assert.deepEqual(page.events, [
    'goto',
    'read 0 dark false',
    'frame 1',
    'read 1 dark false',
    'frame 2',
    'read 2 dark true',
    'frame 3',
    'read 3 dark true',
    'frame 4',
    'read 4 dark true',
    'frame 5',
    'read 5 dark true',
    'walk 5',
  ]);
  assert.match(failures[0].line, /walker started/u);
});

test('measurePage reports a permanent aria-busy region before any attempt to walk it', async () => {
  const page = browserPage([{ busy: true, widthSum: 110 }], 16_000);
  const failures = [];
  await measurePage(page, '/fixture', 'fixture', 'dark', failures, {});
  assert.equal(
    page.events.some((event) => event.startsWith('walk')),
    false,
  );
  assert.match(failures[0].line, /fixture .*section\.prl-spot-editor__result.*painted layer was not scored/u);
});

test('the editor-loading clause still names the Save button the spot editor disables while it loads', () => {
  const editor = readFileSync(resolve(HERE, '../apps/web/src/components/SpotEditor.tsx'), 'utf8');
  const bar = editor.indexOf('<div className="prl-spot-editor__bar" key="actions">');
  assert.notEqual(bar, -1, 'the spot editor no longer draws its action bar with this class');
  assert.match(
    editor.slice(bar, bar + 200),
    /<Button variant="primary"[^>]*aria-disabled=\{!ready\}>\s*Save/u,
  );
  assert.match(String(readPaintSample), /'\.prl-spot-editor__bar button\[aria-disabled="true"\]'/u);
});

test('the DOM reader checks aria-busy on main and ignores it outside main', () => {
  const root = { scrollWidth: width, clientWidth: width };
  const main = {
    id: 'prl-main',
    tagName: 'MAIN',
    __reactFiber$audit: 1,
    getAttribute: (name) => (name === 'aria-busy' ? 'true' : null),
    querySelector: () => null,
  };
  const document = {
    documentElement: root,
    body: { querySelectorAll: () => [] },
    fonts: { status: 'loaded' },
    getElementById: () => main,
    getAnimations: () => [],
    querySelector: () => ({ id: 'busy-footer' }),
  };
  const read = () => readPaintSample(document, { innerWidth: width }, () => ({ fontSize: '16px' }));
  assert.equal(read().busy, 'main#prl-main');
  main.getAttribute = () => null;
  assert.equal(read().busy, null);
  assert.equal(read().hydrated, true);
});

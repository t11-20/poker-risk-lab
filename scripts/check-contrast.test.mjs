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
import {
  measurePage,
  paintProblems,
  readPaintSample,
  settledPaintSource,
  waitForSettledPaint,
  withPage,
} from './check-contrast.mjs';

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
    '<main id="prl-main"></main>' +
    '<script>document.getElementById("prl-main")["__reactFiber$audit"]=1</script>' +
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

test('a third quiet sample whose read ran past the deadline is not scored', async () => {
  let clock = 0;
  const read = () => {
    clock += 40;
    return settled;
  };
  await assert.rejects(
    waitForSettledPaint(
      read,
      () => true,
      width,
      { frames: 10, deadlineMs: 100 },
      () => assert.fail('scored after the deadline'),
      () => clock,
    ),
    /waiting for a confirming frame/u,
  );
  assert.equal(clock, 120);
});

// The page's own timer, racing a frame that never comes, is what ends the wait inside the deadline.
test('the in-page frame wait gives up on its own timer when no frame arrives', {
  timeout: 5_000,
}, async () => {
  const main = { __reactFiber$audit: 1, getAttribute: () => null, querySelector: () => null };
  let frames = 0;
  const context = {
    document: {
      documentElement: { clientWidth: width, scrollWidth: width },
      body: { querySelectorAll: () => [] },
      fonts: { status: 'loaded' },
      getElementById: () => main,
      getAnimations: () => [],
      querySelector: () => null,
    },
    window: { innerWidth: width },
    getComputedStyle: () => ({ fontSize: '16px' }),
    performance,
    requestAnimationFrame: () => {
      frames += 1;
      return frames;
    },
    cancelAnimationFrame: () => undefined,
    setTimeout,
    clearTimeout,
  };
  const started = performance.now();
  await assert.rejects(
    runInNewContext(settledPaintSource(width, { limits: { frames: 5, deadlineMs: 50 } }), context),
    /waiting for a confirming frame/u,
  );
  assert.equal(frames, 1);
  assert.ok(performance.now() - started < 1_000, 'the wait outlived its own deadline');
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
    querySelector(selector) {
      if (selector === '[aria-busy="true"]') return frame().busy ? busy : null;
      throw new Error(`unexpected selector ${selector}`);
    },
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

test('the DOM reader asks the whole document for aria-busy, not only main', () => {
  const header = { id: '', tagName: 'SPAN', getAttribute: () => null };
  let found = header;
  const asked = [];
  const document = {
    documentElement: { scrollWidth: width, clientWidth: width },
    body: { querySelectorAll: () => [] },
    fonts: { status: 'loaded' },
    getElementById: () => ({ querySelector: () => null }),
    getAnimations: () => [],
    querySelector(selector) {
      asked.push(selector);
      return found;
    },
  };
  const read = () => readPaintSample(document, { innerWidth: width }, () => ({ fontSize: '16px' }));
  assert.equal(read().busy, 'span');
  assert.deepEqual(asked, ['[aria-busy="true"]']);
  found = null;
  assert.equal(read().busy, null);
});

const READER_PAGE = `<!doctype html>
<html lang="en">
  <head>
    <title>settle reader fixture</title>
    <style>body { margin: 0; } #box { width: 100px; height: 8px; }</style>
  </head>
  <body><main id="prl-main"><div id="box"></div></main></body>
</html>`;

/** Serves the reader page, and holds a font request open until `releaseFont`, so the fonts stay loading. */
async function withReaderServer(run) {
  let releaseFont = () => undefined;
  const fontAnswered = new Promise((answered) => {
    releaseFont = answered;
  });
  const server = createServer((request, response) => {
    if (request.url === '/held.woff2') {
      fontAnswered.then(() => {
        response.writeHead(404);
        response.end();
      });
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(READER_PAGE);
  });
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  try {
    return await run(`http://127.0.0.1:${server.address().port}`, releaseFont);
  } finally {
    releaseFont();
    server.closeAllConnections();
    await new Promise((closed) => server.close(closed));
  }
}

// Each reading is flipped both ways on a real page, so a reader that returns a constant fails here.
test('the settle reader takes every reading from the live page', {
  skip: chromeSkip,
  timeout: 120_000,
}, async (t) => {
  await withReaderServer((origin, releaseFont) =>
    withPage(false, async (page) => {
      await page.goto(`${origin}/`);
      const read = () => page.evaluate(`(${readPaintSample})(document, window, getComputedStyle)`);
      const run = (source) => page.evaluate(`(async () => { ${source} })()`);

      await t.test('hydrated needs a React fiber on main', async () => {
        assert.equal((await read()).hydrated, false);
        await run("document.getElementById('prl-main')['__reactFiber$test'] = {};");
        assert.equal((await read()).hydrated, true);
      });

      await t.test('fonts reports a font set that is still loading', async () => {
        assert.equal((await read()).fonts, 'loaded');
        await run(`
          const face = new FontFace('Held', 'url(/held.woff2)');
          document.fonts.add(face);
          window.heldFont = face.load().catch(() => null);
        `);
        assert.equal((await read()).fonts, 'loading');
        releaseFont();
        await run('await window.heldFont; await document.fonts.ready;');
        assert.equal((await read()).fonts, 'loaded');
      });

      await t.test('animations counts a running one after it has started, and not a paused one', async () => {
        await run(`
          window.drain = document.getElementById('box').animate([{ opacity: 0 }, { opacity: 1 }], 60_000);
          await window.drain.ready;
        `);
        assert.deepEqual(await run('return [window.drain.pending, window.drain.playState];'), [
          false,
          'running',
        ]);
        assert.equal((await read()).animations, 1);
        await run('window.drain.pause(); await window.drain.ready;');
        assert.equal((await read()).animations, 0);
        await run('window.drain.play();');
        assert.equal(await run('return window.drain.pending;'), true);
        assert.equal((await read()).animations, 1);
        await run('window.drain.cancel();');
        assert.equal((await read()).animations, 0);
      });

      await t.test('geometry follows the boxes, the overflow and the root font size', async () => {
        const before = await read();
        assert.equal(before.innerWidth, 1440);
        assert.equal(before.clientWidth, 1440);
        assert.equal(before.scrollWidth, 1440);
        assert.equal(before.rootFontSize, 16);
        await run("document.getElementById('box').style.width = '300px';");
        assert.equal((await read()).widthSum - before.widthSum, 200);
        await run(`
          const wide = document.createElement('div');
          wide.id = 'wide';
          wide.style.cssText = 'width: 3000px; height: 1px;';
          document.body.append(wide);
          document.documentElement.style.fontSize = '20px';
        `);
        const after = await read();
        assert.equal(after.scrollWidth, 3000);
        assert.equal(after.clientWidth, 1440);
        assert.equal(after.rootFontSize, 20);
        await run("document.getElementById('wide').remove(); document.documentElement.style.fontSize = '';");
        const metrics = { height: 900, deviceScaleFactor: 1, mobile: false };
        await page.send('Emulation.setDeviceMetricsOverride', { ...metrics, width: 1000 });
        const narrow = await read();
        await page.send('Emulation.setDeviceMetricsOverride', { ...metrics, width: 1440 });
        assert.deepEqual([narrow.innerWidth, narrow.clientWidth], [1000, 1000]);
      });

      await t.test('busy names the region that carries aria-busy', async () => {
        assert.equal((await read()).busy, null);
        await run(`
          const region = document.createElement('section');
          region.id = 'report';
          region.className = 'prl-spot-editor__result  prl-panel';
          region.setAttribute('aria-busy', 'true');
          document.getElementById('prl-main').append(region);
        `);
        assert.equal((await read()).busy, 'section#report.prl-spot-editor__result.prl-panel');
        await run("document.getElementById('report').setAttribute('aria-busy', 'false');");
        assert.equal((await read()).busy, null);
        // The header's session read sits outside main, and the page is not settled until it lands.
        await run(`
          const readout = document.createElement('span');
          readout.id = 'readout';
          readout.setAttribute('aria-busy', 'true');
          document.body.prepend(readout);
        `);
        assert.equal((await read()).busy, 'span#readout');
        await run("document.getElementById('readout').remove();");
        assert.equal((await read()).busy, null);
      });

      await t.test('editorLoading follows the disabled Save button', async () => {
        assert.equal((await read()).editorLoading, false);
        await run(`
          const bar = document.createElement('div');
          bar.className = 'prl-spot-editor__bar';
          bar.innerHTML = '<button aria-disabled="true">Save</button>';
          document.getElementById('prl-main').append(bar);
        `);
        assert.equal((await read()).editorLoading, true);
        await run(
          "document.querySelector('.prl-spot-editor__bar button').setAttribute('aria-disabled', 'false');",
        );
        assert.equal((await read()).editorLoading, false);
      });
    }),
  );
});

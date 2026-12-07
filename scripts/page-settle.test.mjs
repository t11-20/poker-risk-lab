#!/usr/bin/env node
/**
 * The settle rule all three browser gates share. The live-page reader test needs Chrome and skips by name
 * without one; everything else runs the reader, the problems list and the wait on scripted samples.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { describe, it, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { withPage } from './check-contrast.mjs';
import { chromePath } from './chrome-devtools.mjs';
import {
  IN_PAGE_LIMITS,
  PAINT_SAMPLE,
  paintProblems,
  readPaintSample,
  settledPaintSource,
  waitForSettledPaint,
} from './page-settle.mjs';
import { LAYOUT_PAINT_LIMITS } from './text-layout-audit.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

let chromeSkip = false;
try {
  chromePath();
} catch {
  chromeSkip = 'no Chrome on this machine, so the live-page reader cannot be driven — set CHROME_PATH';
}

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

// A page's own promise callbacks can write the DOM, so none may run between the last read and the score.
test('a synchronous read is scored before any microtask it queued', async () => {
  let written = false;
  let reads = 0;
  const scored = await waitForSettledPaint(
    () => {
      reads += 1;
      if (reads === 3) {
        queueMicrotask(() => {
          written = true;
        });
      }
      return settled;
    },
    () => true,
    width,
    { frames: 3, deadlineMs: 1000 },
    () => written,
    () => 0,
  );
  assert.equal(reads, 3);
  assert.equal(scored, false, 'the score saw a write queued after the last read');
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
  const asked = [];
  await assert.rejects(
    waitForSettledPaint(
      read,
      (remaining) => {
        asked.push(remaining);
        return true;
      },
      width,
      { frames: 10, deadlineMs: 100 },
      () => assert.fail('scored after the deadline'),
      () => clock,
    ),
    /waiting for a confirming frame/u,
  );
  assert.equal(clock, 120);
  // A frame is never asked for once no time is left to wait for it.
  assert.deepEqual(asked, [60, 20]);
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

// Contrast and keyboard check the viewport only through the width this source carries into the page.
test('the in-page wait refuses a viewport that is not the width it was built for', async () => {
  const main = { __reactFiber$audit: 1, getAttribute: () => null, querySelector: () => null };
  const context = {
    document: {
      documentElement: { clientWidth: 1000, scrollWidth: 1000 },
      body: { querySelectorAll: () => [] },
      fonts: { status: 'loaded' },
      getElementById: () => main,
      getAnimations: () => [],
      querySelector: () => null,
    },
    window: { innerWidth: 1000 },
    getComputedStyle: () => ({ fontSize: '16px' }),
    performance,
    requestAnimationFrame: (callback) => {
      queueMicrotask(callback);
      return 1;
    },
    cancelAnimationFrame: () => undefined,
    setTimeout,
    clearTimeout,
  };
  await assert.rejects(
    runInNewContext(settledPaintSource(width, { limits: { frames: 4, deadlineMs: 5_000 } }), context),
    /viewport is 1000px, asked for 1440px/u,
  );
});

describe('the rule at test:layout’s two quiet samples', () => {
  // The numbers are the frame read the instant setDeviceMetricsOverride returned, on a cold profile
  // at 200% text: home scrolled at 472px in a 360px viewport, and the age-check error page still had
  // 14 animations with its gate short of the width it held a frame later.
  const narrow = 360;
  const stale = {
    innerWidth: 360,
    scrollWidth: 472,
    clientWidth: 360,
    rootFontSize: 32,
    fonts: 'loaded',
    hydrated: true,
    animations: 14,
    widthSum: 18000,
    busy: null,
    editorLoading: false,
  };
  const quietPhone = { ...stale, scrollWidth: 360, animations: 0, widthSum: 23330 };
  const two = { ...LAYOUT_PAINT_LIMITS, deadlineMs: 60_000 };

  /** Plays `frames` one per frame and stops after the last; `ready` is whether it would have measured. */
  async function settle(frames, limits = two) {
    let at = 0;
    try {
      const sample = await waitForSettledPaint(
        () => frames[at],
        () => {
          at += 1;
          return true;
        },
        narrow,
        { ...limits, frames: frames.length },
      );
      return { ready: true, sample, problems: '' };
    } catch (error) {
      return { ready: false, problems: String(error.message) };
    }
  }

  it('rejects the transitional frame, including one that matches the frame before it', async () => {
    const once = await settle([quietPhone]);
    assert.equal(once.ready, false);
    assert.match(once.problems, /waiting for a confirming frame/u);
    const held = await settle([stale, stale]);
    assert.equal(held.ready, false, 'a frame with animations still running was accepted');
    assert.match(held.problems, /14 animation\(s\) still running/u);
  });

  it('rejects a settled frame that does not match the frame before it', async () => {
    const moved = await settle([{ ...stale, animations: 0 }, quietPhone]);
    assert.equal(moved.ready, false);
    assert.match(moved.problems, /layout moved between frames/u);
  });

  it('accepts the second frame of a layout that has stopped moving', async () => {
    assert.equal((await settle([quietPhone])).ready, false);
    assert.equal((await settle([quietPhone, quietPhone])).ready, true);
  });

  it('rejects a frame whose fonts are still loading or that has not hydrated', async () => {
    const loading = { ...quietPhone, fonts: 'loading' };
    const fonts = await settle([loading, loading]);
    assert.equal(fonts.ready, false);
    assert.match(fonts.problems, /fonts are loading/u);
    const shell = { ...quietPhone, hydrated: false };
    const hydration = await settle([shell, shell]);
    assert.equal(hydration.ready, false);
    assert.match(hydration.problems, /has not hydrated/u);
  });

  it('rejects a frame whose viewport is not the one asked for', async () => {
    const wide = { ...quietPhone, innerWidth: 1920 };
    const verdict = await settle([wide, wide]);
    assert.equal(verdict.ready, false);
    assert.match(verdict.problems, /viewport is 1920px, asked for 360px/u);
  });

  it('rejects a page that is still loading and names the busy element', async () => {
    const loading = { ...quietPhone, busy: 'section.prl-spot-editor__result' };
    const verdict = await settle([loading, loading]);
    assert.equal(verdict.ready, false);
    assert.match(verdict.problems, /content is still loading: section\.prl-spot-editor__result/u);
  });

  // Sandwiched, so a quiet sample on each side cannot complete the pair across the odd one out.
  for (const [field, value, reason] of [
    ['scrollWidth', 472, /layout moved between frames/u],
    ['clientWidth', 344, /layout moved between frames/u],
    ['widthSum', 18000, /layout moved between frames/u],
    ['rootFontSize', 16, /layout moved between frames/u],
    ['animations', 14, /waiting for a confirming frame/u],
    ['busy', 'section.prl-spot-editor__result', /waiting for a confirming frame/u],
    ['editorLoading', true, /waiting for a confirming frame/u],
  ]) {
    it(`rejects quiet frames on either side of one that differs only in ${field}`, async () => {
      const verdict = await settle([quietPhone, { ...quietPhone, [field]: value }, quietPhone]);
      assert.equal(verdict.ready, false, `${field} did not break the run of quiet frames`);
      assert.match(verdict.problems, reason);
    });
  }

  it('accepts a stable root pinned in px, which the unscaled check reports', async () => {
    const pinned = { ...quietPhone, rootFontSize: 10 };
    assert.equal((await settle([pinned, pinned])).ready, true);
  });

  it('waits past the transitional frame and returns the settled one', async () => {
    const frames = [stale, quietPhone, quietPhone];
    let reads = 0;
    const order = [];
    const sample = await waitForSettledPaint(
      () => {
        const frame = frames[reads];
        reads += 1;
        order.push('read');
        return frame;
      },
      () => {
        order.push('frame');
        return Promise.resolve();
      },
      narrow,
      { frames: 6, deadlineMs: 5_000, quiet: 2 },
    );
    assert.equal(sample, quietPhone);
    assert.equal(reads, 3, 'the transitional frame was treated as settled');
    assert.deepEqual(
      order,
      ['read', 'frame', 'read', 'frame', 'read'],
      'two reads in one frame always match',
    );
  });

  it('stops when the deadline passes, before the frame cap', async () => {
    let reads = 0;
    await assert.rejects(
      () =>
        waitForSettledPaint(
          async () => {
            reads += 1;
            await delay(25);
            return stale;
          },
          async () => {
            /* The frame clock is the caller's. Nothing to advance here. */
          },
          narrow,
          { frames: 30, deadlineMs: 40, quiet: 2 },
        ),
      /not ready to measure at 360px: 14 animation\(s\) still running/u,
    );
    assert.ok(reads < 10, `the deadline did not stop the wait (read ${String(reads)} frames)`);
  });

  it('fails the gate when the page never settles, instead of measuring it', async () => {
    await assert.rejects(
      () =>
        waitForSettledPaint(
          async () => stale,
          async () => {
            /* The frame clock is the caller's. Nothing to advance here. */
          },
          narrow,
          { frames: 4, deadlineMs: 5_000, quiet: 2 },
        ),
      /not ready to measure at 360px: 14 animation\(s\) still running/u,
    );
  });

  it('checks no viewport for a window nobody resized, and names the window when it gives up', async () => {
    const any = { ...quietPhone, innerWidth: 999 };
    assert.deepEqual(paintProblems(any, null), []);
    const sample = await waitForSettledPaint(
      () => any,
      () => true,
      null,
      { frames: 2, deadlineMs: 5_000, quiet: 2 },
    );
    assert.equal(sample, any);
    await assert.rejects(
      waitForSettledPaint(
        () => stale,
        () => true,
        null,
        { frames: 2, deadlineMs: 5_000, quiet: 2 },
      ),
      /not ready to measure at the window: 14 animation/u,
    );
  });

  it('needs three quiet samples when a gate names no count', async () => {
    assert.equal(IN_PAGE_LIMITS.quiet, 3);
    assert.equal((await settle([quietPhone, quietPhone], { deadlineMs: 60_000 })).ready, false);
    assert.equal((await settle([quietPhone, quietPhone, quietPhone], { deadlineMs: 60_000 })).ready, true);
  });
});

function descendants(node) {
  const out = [];
  for (const child of node.childNodes) out.push(child, ...descendants(child));
  return out;
}

/** `*`, `[a="v"]`, `tag[a="v"]`, and one `.class` ancestor before either. Anything else throws. */
function matches(node, selector) {
  if (selector === '*') return true;
  const scoped = /^\.([\w-]+) (.+)$/u.exec(selector);
  if (scoped !== null) {
    let up = node.parent;
    while (up !== undefined && !(up.attrs.class ?? '').split(' ').includes(scoped[1])) up = up.parent;
    return up !== undefined && matches(node, scoped[2]);
  }
  const attr = /^([a-z]*)\[([^=]+)="([^"]*)"\]$/u.exec(selector);
  if (attr !== null) {
    return (
      (attr[1] === '' || node.tagName === attr[1].toUpperCase()) && node.getAttribute(attr[2]) === attr[3]
    );
  }
  throw new Error(`selector ${selector} is not implemented`);
}

/** A document the in-page reader can walk. Methods sit on the object; the fiber key is the only extra. */
function paintElement(tag, props = {}) {
  const node = {
    tagName: tag.toUpperCase(),
    id: props.id ?? '',
    childNodes: [],
    width: props.width ?? 0,
    attrs: props.attrs ?? {},
    getAttribute(name) {
      return Object.hasOwn(this.attrs, name) ? this.attrs[name] : null;
    },
    getBoundingClientRect() {
      return { width: this.width };
    },
    querySelector(selector) {
      return descendants(this).find((child) => matches(child, selector)) ?? null;
    },
    querySelectorAll(selector) {
      return descendants(this).filter((child) => matches(child, selector));
    },
  };
  if (props.fiber === true) node['__reactFiber$audit'] = 1;
  for (const child of props.children ?? []) {
    child.parent = node;
    node.childNodes.push(child);
  }
  return node;
}

function paintDocument({
  mainAttrs = {},
  mainFiber = true,
  children = [],
  extra = [],
  animations = [],
  fonts = 'loaded',
  scrollWidth = 360,
  clientWidth = 360,
} = {}) {
  const main = paintElement('main', {
    id: 'prl-main',
    attrs: { class: 'prl-app__main', ...mainAttrs },
    fiber: mainFiber,
    width: 100,
    children,
  });
  const body = paintElement('body', { width: 360, children: [main, ...extra] });
  const html = paintElement('html', { children: [body] });
  html.scrollWidth = scrollWidth;
  html.clientWidth = clientWidth;
  const all = [html, ...descendants(html)];
  return {
    documentElement: html,
    body,
    fonts: { status: fonts },
    getElementById(id) {
      return all.find((node) => node.id === id) ?? null;
    },
    getAnimations() {
      return animations;
    },
    querySelector(selector) {
      return all.find((node) => matches(node, selector)) ?? null;
    },
  };
}

/** Runs the string Chrome evaluates, not a second copy of the reader. */
function readPaint(doc, innerWidth = 360, fontSize = '32px') {
  return runInNewContext(PAINT_SAMPLE, {
    document: doc,
    window: { innerWidth },
    getComputedStyle: () => ({ fontSize }),
  });
}

describe('the in-page paint sample', () => {
  it('reads the viewport, the root box and the font status from the document', () => {
    const sample = readPaint(
      paintDocument({ fonts: 'loading', scrollWidth: 400, clientWidth: 345 }),
      360,
      '32px',
    );
    assert.equal(sample.innerWidth, 360);
    assert.equal(sample.scrollWidth, 400);
    assert.equal(sample.clientWidth, 345);
    assert.equal(sample.rootFontSize, 32);
    assert.equal(sample.fonts, 'loading');
  });

  it('sums rounded border boxes, so a subpixel column still moves the total', () => {
    const sample = readPaint(
      paintDocument({
        children: [
          paintElement('section', { width: 10.4 }),
          paintElement('p', { width: 0.4 }),
          paintElement('p', { width: 20.6 }),
        ],
      }),
    );
    // 100 (main) + 10 + 0 + 21. Main is a descendant of body, so it is in the sum.
    assert.equal(sample.widthSum, 131);
  });

  it('counts a running or pending animation and ignores a finished or paused one', () => {
    const sample = readPaint(
      paintDocument({
        animations: [{ playState: 'running' }, { playState: 'finished' }, { playState: 'paused' }],
      }),
    );
    assert.equal(sample.animations, 1);
    const queued = readPaint(paintDocument({ animations: [{ pending: true, playState: 'paused' }] }));
    assert.equal(queued.animations, 1);
  });

  it('is hydrated only when main carries a React fiber', () => {
    assert.equal(readPaint(paintDocument({ mainFiber: true })).hydrated, true);
    assert.equal(readPaint(paintDocument({ mainFiber: false })).hydrated, false);
  });

  it('names an aria-busy element anywhere in the document, the header included', () => {
    const inside = readPaint(
      paintDocument({
        children: [
          paintElement('section', {
            attrs: { class: 'prl-spot-editor__result', 'aria-busy': 'true' },
          }),
        ],
      }),
    );
    assert.equal(inside.busy, 'section.prl-spot-editor__result');
    const onMain = readPaint(paintDocument({ mainAttrs: { 'aria-busy': 'true' } }));
    assert.equal(onMain.busy, 'main#prl-main.prl-app__main');
    const notTrue = readPaint(
      paintDocument({
        children: [paintElement('section', { attrs: { 'aria-busy': 'false' } })],
      }),
    );
    assert.equal(notTrue.busy, null);
    const outside = readPaint(
      paintDocument({
        extra: [paintElement('footer', { attrs: { 'aria-busy': 'true' } })],
      }),
    );
    assert.equal(outside.busy, 'footer');
  });

  it('sees the spot editor loading only while its Save button is disabled', () => {
    const editor = (disabled) =>
      paintDocument({
        children: [
          paintElement('div', {
            attrs: { class: 'prl-spot-editor__bar' },
            children: [paintElement('button', { attrs: { 'aria-disabled': disabled } })],
          }),
        ],
      });
    assert.equal(readPaint(editor('true')).editorLoading, true);
    assert.equal(readPaint(editor('false')).editorLoading, false);
    assert.equal(readPaint(paintDocument()).editorLoading, false);
  });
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
      const read = () => page.evaluate(PAINT_SAMPLE);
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
        // A paint between DevTools calls can start the pending animation before it is sampled.
        assert.deepEqual(
          await run(`
            window.drain.play();
            return [window.drain.pending, (${PAINT_SAMPLE}).animations];
          `),
          [true, 1],
        );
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

// The rule drifted while it had two copies, so no gate may carry its own and every gate must import it.
test('every browser gate takes the settle rule from this module and defines none of it', () => {
  const gates = ['check-contrast.mjs', 'keyboard-audit.mjs', 'text-layout-audit.mjs'].map((name) => [
    name,
    readFileSync(resolve(HERE, name), 'utf8'),
  ]);
  const ownCopy =
    /^(?:export )?(?:async )?(?:function|const) (?:readPaintSample|paintProblems|paintReadiness|waitForSettledPaint|nextPaintFrame|settledPaintSource|PAINT_SAMPLE)\b/mu;
  for (const [name, source] of gates) {
    assert.doesNotMatch(source, ownCopy, `${name} carries its own copy of the settle rule`);
    assert.match(source, /^import \{[^}]+\} from '\.\/page-settle\.mjs';$/mu, name);
  }
  assert.ok(settledPaintSource(width).includes(String(readPaintSample)));
  assert.ok(PAINT_SAMPLE.includes(String(readPaintSample)));
});

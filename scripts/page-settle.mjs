/**
 * The one "page has settled" rule for design:contrast, test:keyboard and test:layout. Chrome evaluates
 * these functions from their own source, so each may use only what `settledPaintSource` puts beside it.
 */

/**
 * `widthSum` moves when a column keeps its old width and the document does not scroll. `busy` is asked of
 * the whole document, because the header's session read sits outside `#prl-main`.
 */
export function readPaintSample(document, window, getComputedStyle) {
  const root = document.documentElement;
  const main = document.getElementById('prl-main');
  let widthSum = 0;
  const nodes = document.body === null ? [] : document.body.querySelectorAll('*');
  for (const el of nodes) widthSum += Math.round(el.getBoundingClientRect().width);
  let animations = 0;
  for (const animation of document.getAnimations()) {
    if (animation.pending || animation.playState === 'running') animations += 1;
  }
  let busy = null;
  const busyEl = document.querySelector('[aria-busy="true"]');
  if (busyEl !== null) {
    const id = busyEl.id === '' ? '' : `#${busyEl.id}`;
    const raw = busyEl.getAttribute('class') ?? '';
    const classes = raw.trim() === '' ? '' : `.${raw.trim().split(/\s+/u).join('.')}`;
    busy = `${busyEl.tagName.toLowerCase()}${id}${classes}`;
  }
  // Save starts disabled while the local library loads. Its active ink transitions after that commit.
  const editorLoading = main?.querySelector('.prl-spot-editor__bar button[aria-disabled="true"]') != null;
  return {
    innerWidth: window.innerWidth,
    scrollWidth: root.scrollWidth,
    clientWidth: root.clientWidth,
    rootFontSize: Number.parseFloat(getComputedStyle(root).fontSize),
    fonts: document.fonts.status,
    hydrated: main !== null && Object.keys(main).some((key) => key.startsWith('__reactFiber$')),
    animations,
    widthSum,
    busy,
    editorLoading,
  };
}

/** The reader as Chrome evaluates it, so the page and the tests run the same source. */
export const PAINT_SAMPLE = `(${readPaintSample})(document, window, getComputedStyle)`;

/** A null width is a window nobody resized, so only its own stability is checked. */
export function paintProblems(sample, width) {
  const problems = [];
  if (width !== null && sample.innerWidth !== width) {
    problems.push(`viewport is ${sample.innerWidth}px, asked for ${width}px`);
  }
  if (sample.fonts !== 'loaded') problems.push(`fonts are ${sample.fonts}`);
  if (sample.hydrated !== true) problems.push('the page has not hydrated');
  if (sample.animations !== 0) {
    problems.push(`${String(sample.animations)} animation(s) still running or pending`);
  }
  if (sample.busy !== null) problems.push(`content is still loading: ${sample.busy}`);
  if (sample.editorLoading) problems.push('the spot editor is still loading its saved library');
  return problems;
}

/**
 * A problem resets the count of quiet samples, so a busy or animating frame between quiet ones cannot
 * complete it. A synchronous read is not awaited, so `score` runs before any microtask the read queued.
 */
export async function waitForSettledPaint(
  read,
  nextFrame,
  width,
  limits,
  score = (sample) => sample,
  now = () => performance.now(),
) {
  const needed = limits.quiet ?? 3;
  const deadline = now() + limits.deadlineMs;
  let previous = null;
  let quiet = 0;
  let lastProblems = ['no sample was read'];
  for (let frame = 0; frame < limits.frames && now() < deadline; frame += 1) {
    const raw = read();
    const sample = typeof raw?.then === 'function' ? await raw : raw;
    const problems = paintProblems(sample, width);
    if (problems.length === 0) {
      const stable =
        previous !== null &&
        previous.scrollWidth === sample.scrollWidth &&
        previous.clientWidth === sample.clientWidth &&
        previous.widthSum === sample.widthSum &&
        previous.rootFontSize === sample.rootFontSize;
      quiet = stable ? quiet + 1 : 1;
      // A read can run past the deadline, and a sample taken then is not scored.
      if (quiet === needed && now() < deadline) return score(sample);
      lastProblems = [
        previous !== null && !stable ? 'layout moved between frames' : 'waiting for a confirming frame',
      ];
      previous = sample;
    } else {
      lastProblems = problems;
      quiet = 0;
      previous = null;
    }
    const remaining = deadline - now();
    if (frame + 1 >= limits.frames || remaining <= 0 || (await nextFrame(remaining)) === false) break;
  }
  const where = width === null ? 'the window' : `${String(width)}px`;
  throw new Error(`the page was not ready to measure at ${where}: ${lastProblems.join('; ')}`);
}

/** A tab whose frames stop must not hold the wait past its deadline, so a timer races the frame. */
export function nextPaintFrame(remaining) {
  return new Promise((done) => {
    const frame = requestAnimationFrame(() => {
      clearTimeout(timer);
      done(true);
    });
    const timer = setTimeout(() => {
      cancelAnimationFrame(frame);
      done(false);
    }, remaining);
  });
}

/**
 * Contrast and keyboard settle once per page and score in the last sample's turn, so a late colour
 * transition needs a third quiet sample. The ceiling fails loudly: the spot editor held aria-busy for
 * 0.15-0.3 s after hydration at load averages up to 22 on a 10-core Mac (13 runs, 2026-12-07).
 */
export const IN_PAGE_LIMITS = { frames: 10_000, deadlineMs: 60_000, quiet: 3 };

/** One evaluate that waits in the page and runs `score` in the turn of the last quiet sample. */
export function settledPaintSource(width, { limits = IN_PAGE_LIMITS, prepare = '', score = 'true' } = {}) {
  return `(() => {
    const paintProblems = ${paintProblems};
    const read = () => {
      ${prepare}
      return (${readPaintSample})(document, window, getComputedStyle);
    };
    return (${waitForSettledPaint})(read, ${nextPaintFrame}, ${JSON.stringify(width)},
      ${JSON.stringify(limits)}, () => (${score}));
  })()`;
}

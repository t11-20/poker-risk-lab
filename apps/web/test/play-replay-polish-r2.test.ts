/**
 * Round-2 play and replay polish, each rule pinned to what Chrome measured before it. Figures are from
 * `/review/hand-0042`, `/play?state=…`, `/record` and `/age-check` at the widths named.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { HandReviewResponse } from '@prl/contracts';
import { createElement, type ReactElement } from 'react';
import { atRuleBodies, ruleValue as value } from '../../../packages/ui/test/support/css-math.ts';
import { REVIEW_HAND_SHOWDOWN } from '../src/fixtures/review.ts';
import { buildHandReplay } from '../src/lib/hand-replay.ts';
import { railFocusTop, revealReplayStage, timelineClickSource } from '../src/lib/replay-navigation.ts';
import { importPage, markup } from './page-render.ts';

// After page-render's hooks, which compile the package's `.tsx`.
const { PotDisplay } = (await import('@prl/ui')) as typeof import('@prl/ui');

const HERE = dirname(fileURLToPath(import.meta.url));
const uncommented = (path: string): string => readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');
const style = (name: string): string => uncommented(join(HERE, '..', 'src', 'styles', name));
const components = uncommented(
  join(HERE, '..', '..', '..', 'packages', 'ui', 'src', 'styles', 'components.css'),
);
const review = style('review.css');
const play = style('play.css');
const page = style('page.css');
const legal = style('legal.css');

const PHONE = '@media (width < 37.5em)';
const COLUMN = '@container prl-play-column (min-width: 46rem)';
const LIVE = '.prl-play:has(.prl-play__connection--live)';

describe('the replay transport', () => {
  it('spans the stage’s full width in every layout, so no stage text is sliced at its edge (REGRESSION)', () => {
    // Capped at 60rem below 42em of height, the band ended at x=1000 of a 1240px stage at 1280x600.
    const column = '.prl-replay__transport-column';
    const rules = [...review.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].filter(([, selector = '']) =>
      selector.includes(column),
    );
    assert.ok(rules.length > 0, `read no ${column} rule`);
    for (const [, selector = '', body = ''] of rules) {
      assert.doesNotMatch(
        body,
        /(?:^|;)\s*(?:max-)?(?:inline-size|width)\s*:/u,
        `${selector.trim()} caps the band`,
      );
    }
    assert.equal(value(review, column, 'position'), 'sticky');
  });

  it('has one width on every step, not its headline’s (REGRESSION)', () => {
    // 516-570px at 1440 and 274-340px at 390, so Next's right edge moved 28-32px between steps.
    assert.equal(
      value(review, '.prl-replay__transport', 'inline-size'),
      'min(100%, calc(4 * var(--prl-space-16)))',
    );
    assert.equal(value(review, '.prl-replay__transport', 'max-inline-size'), undefined);
    assert.equal(value(review, '.prl-replay__transport', 'margin-inline'), 'auto');
  });

  it('covers scrolling text with a hairline that leaves the sticky height intact', () => {
    const column = '.prl-replay__transport-column';
    assert.equal(value(review, column, 'background-color'), 'var(--prl-surface-page)');
    assert.equal(value(review, `${column}::before`, 'border-block-end'), 'var(--prl-hairline)');
    for (const property of ['padding', 'padding-block', 'border', 'border-block-end']) {
      assert.equal(value(review, column, property), undefined);
    }
  });

  it('holds two headline lines on a phone, so the sticky bar keeps one height', () => {
    assert.equal(value(atRuleBodies(review, PHONE), '.prl-replay__headline', 'min-block-size'), '2lh');
  });
});

describe('the replay’s reading order', () => {
  it('puts the transport and the table before the timeline and its instructions (REGRESSION)', async () => {
    // The felt started at 1,277px of a 900px window at 1440, under the note and a 252px timeline.
    const { HandReplay } = await importPage<{
      HandReplay: (props: {
        review: HandReviewResponse;
        replay: ReturnType<typeof buildHandReplay>;
      }) => ReactElement;
    }>('../src/components/HandReplay.tsx');
    const html = markup(
      createElement(HandReplay, {
        review: REVIEW_HAND_SHOWDOWN,
        replay: buildHandReplay(REVIEW_HAND_SHOWDOWN),
      }),
    );
    const at = (needle: string): number => {
      const found = html.indexOf(needle);
      assert.ok(found >= 0, `${needle} is not in the replay`);
      return found;
    };
    const order = [
      'class="prl-replay__transport-column"',
      'class="prl-replay__transport"',
      'class="prl-replay__stage"',
      'class="prl-note prl-replay__instructions" id=',
      'class="prl-timeline"',
    ].map(at);
    assert.deepEqual(
      order,
      [...order].sort((a, b) => a - b),
      'transport, table, instructions, timeline',
    );
  });
});

describe('the phone Coach sheet', () => {
  it('pins its handle row inside the scroller, on the sheet’s own surface (REGRESSION)', () => {
    // Scrolled 400px, the row sat at y=1 above a sheet that starts at 400: the way out was gone.
    const phone = atRuleBodies(play, PHONE);
    assert.equal(value(phone, '.prl-play__handle-row', 'position'), 'sticky');
    assert.equal(value(phone, '.prl-play__handle-row', 'inset-block-start'), 'var(--prl-space-0)');
    assert.equal(value(phone, '.prl-play__handle-row', 'background-color'), 'var(--prl-surface-panel)');
    assert.equal(value(play, '.prl-play__coach', 'background-color'), 'var(--prl-surface-panel)');
  });

  it('keeps focused controls below the pinned handle in the paint order', () => {
    assert.equal(value(atRuleBodies(play, PHONE), '.prl-play__handle-row', 'z-index'), 'var(--prl-z-sticky)');
  });

  it('reserves the handle’s measured height for reverse tabbing', () => {
    const padding = value(atRuleBodies(play, PHONE), '.prl-play__coach', 'scroll-padding-block-start');
    assert.match(padding ?? '', /var\(--prl-play-handle-height,/u);
  });

  it('leaves the handle row static in the no-script fallback', () => {
    const noScript = atRuleBodies(play, '@media (scripting: none)');
    assert.equal(value(noScript, '.prl-play__handle-row', 'position'), 'static');
  });
});

describe('the decision band from 46rem of column', () => {
  it('spaces the plate with its own margin, so an absent plate leaves no gap (REGRESSION)', () => {
    // At 834 the action bar started at x=57 against a 33px column edge; the hidden plate's gap stayed.
    const column = atRuleBodies(play, COLUMN);
    assert.equal(value(column, '.prl-play__decision', 'column-gap'), 'var(--prl-space-0)');
    assert.equal(value(column, '.prl-play__hud', 'margin-inline-end'), 'var(--prl-space-8)');
  });
});

describe('the live head', () => {
  it('compacts at every width, not only from 900px (REGRESSION)', () => {
    // At 390 the head ran 93-365px and the felt started at 871 of 844.
    assert.equal(value(play, `${LIVE} .prl-play__title`, 'font-size'), 'var(--prl-type-display-3)');
    assert.equal(value(play, `${LIVE} .prl-play__lede`, 'font-size'), 'var(--prl-type-body-sm)');
    assert.equal(value(play, '.prl-play__connection--live .prl-play__facts', 'display'), 'flex');
    assert.equal(value(play, '.prl-play__connection--live .prl-play__facts', 'flex-wrap'), 'wrap');
  });

  it('drops the room’s lede on a phone, and keeps a Legends lede, which names the Coach setting', () => {
    const phone = atRuleBodies(play, PHONE);
    assert.equal(
      value(phone, `${LIVE} .prl-play__head:not(:has(.prl-play__framing)) .prl-play__lede`, 'display'),
      'none',
    );
  });
});

describe('/record from 1024px', () => {
  it('sets Reset and Delete side by side instead of as 1,248px boxes (REGRESSION)', () => {
    const wide = atRuleBodies(page, '@media (min-width: 64em)');
    assert.equal(value(wide, '.prl-record', 'display'), 'grid');
    assert.equal(value(wide, '.prl-record', 'grid-template-columns'), 'repeat(2, minmax(0, 1fr))');
    assert.equal(value(wide, '.prl-record > :not(.prl-panel)', 'grid-column'), '1 / -1');
    assert.equal(value(wide, '.prl-record > .prl-panel:has(.prl-record__figures)', 'grid-column'), '1 / -1');
  });

  it('spans both tracks when Reset is the only panel', () => {
    const wide = atRuleBodies(page, '@media (min-width: 64em)');
    const lone = '.prl-record:not(:has(> .prl-panel ~ .prl-panel)) > .prl-panel';
    assert.equal(value(wide, lone, 'grid-column'), '1 / -1');
  });
});

describe('the sibling-links row', () => {
  it('is not capped by the paragraph measure on the five pages that render it as a <p> (REGRESSION)', () => {
    // 549.8px on /record, /age-check and the legal pages; full width on /review and /lab.
    assert.equal(value(page, '.prl-page-nav', 'max-width'), 'none');
  });

  it('underlines links at rest and keeps their full target', () => {
    const link = '.prl-page-nav a:where(:not(.prl-btn))';
    assert.equal(value(page, link, 'text-decoration'), 'underline');
    assert.equal(value(page, link, 'font-size'), 'var(--prl-type-body-sm)');
    assert.equal(value(page, link, 'min-height'), 'var(--prl-target-min)');
    assert.equal(value(page, `${link}:hover`, 'text-decoration-thickness'), '2px');
  });
});

describe('/age-check', () => {
  it('ends the panel at the head’s edge, 64px short of it before (REGRESSION)', () => {
    assert.equal(value(legal, '.prl-gate', 'max-width'), 'none');
    assert.equal(value(atRuleBodies(legal, PHONE), '.prl-gate', 'padding'), 'var(--prl-space-7)');
  });

  it('runs the standfirst under the title in one column, every child reset', () => {
    // Beside the title it was 283px wide over 8 lines; a one-track template alone made an implicit column.
    const wide = atRuleBodies(legal, '@media (min-width: 62.5em)');
    const head = '.prl-container:has(> .prl-gate) .prl-page-head';
    assert.equal(value(wide, head, 'grid-template-columns'), 'minmax(0, 1fr)');
    assert.equal(value(wide, `${head} > *`, 'grid-column'), '1');
    assert.equal(value(wide, `${head} > *`, 'grid-row'), 'auto');
  });
});

describe('the pot at hand end', () => {
  const sidePot = { amount: 600, eligibleSeats: [3, 4], capPerSeat: 500 };

  it('says "side pot" when there is exactly one (REGRESSION)', () => {
    const html = markup(
      createElement(PotDisplay, {
        total: 1505,
        pots: [
          { index: 0, amount: 905, eligibleSeats: [0, 3, 4], capPerSeat: 300 },
          { index: 1, ...sidePot },
        ],
      }),
    );
    assert.match(html, /plus the side pot below\./u);
  });

  it('keeps the plural for two', () => {
    const html = markup(
      createElement(PotDisplay, {
        total: 1805,
        pots: [
          { index: 0, amount: 905, eligibleSeats: [0, 3, 4], capPerSeat: 300 },
          { index: 1, ...sidePot },
          { index: 2, amount: 300, eligibleSeats: [4], capPerSeat: 800 },
        ],
      }),
    );
    assert.match(html, /plus the side pots below\./u);
  });
});

describe('the winning-card mark and the dealer button', () => {
  it('prints the notch inside the card face, off the felt (REGRESSION)', () => {
    // Flush, the #1e5c40 notch met the #23503c dark felt at 1.1:1 and read as a cut corner.
    assert.equal(
      value(components, '.prl-card--highlighted::after', 'inset-block-start'),
      'var(--prl-space-1)',
    );
    assert.equal(
      value(components, '.prl-card--highlighted::after', 'inset-inline-end'),
      'var(--prl-space-1)',
    );
  });

  it('clears a right-hand seat’s cards from its dealer button (REGRESSION)', () => {
    // The badge sat 4px over the second shown card at 834 and 1440.
    for (const slot of ['right-high', 'right-low']) {
      const right = `.prl-table__field [data-slot="${slot}"] .prl-seat__cluster`;
      assert.equal(value(components, right, 'column-gap'), 'var(--prl-space-8)', slot);
    }
    assert.equal(value(components, '.prl-seat__cluster', 'gap'), 'var(--prl-space-5)');
  });
});

describe('a marker picked under an off-screen table', () => {
  it('requires a pointer click count for pointer activation', () => {
    assert.equal(timelineClickSource(0), 'key');
    assert.equal(timelineClickSource(1), 'pointer');
    assert.equal(timelineClickSource(2), 'pointer');
  });

  function measureReveal(top: number, height: number) {
    const calls: { target: string; options: ScrollIntoViewOptions }[] = [];
    const stage = {
      getBoundingClientRect: () => ({ top, bottom: top + height, height }),
      style: { scrollMarginBlockStart: '' },
      scrollIntoView(options: ScrollIntoViewOptions) {
        calls.push({ target: 'stage', options });
      },
    };
    const replay = {
      querySelector: (selector: string) => (selector === '.prl-replay__stage' ? stage : null),
      scrollIntoView(options: ScrollIntoViewOptions) {
        calls.push({ target: 'replay', options });
      },
    } as unknown as HTMLElement;
    const transport = { getBoundingClientRect: () => ({ height: 72 }) } as HTMLElement;
    revealReplayStage(replay, transport, 800);
    return { calls, margin: stage.style.scrollMarginBlockStart };
  }

  it('scrolls the stage and clears the transport when less than half the stage is visible', () => {
    assert.deepEqual(measureReveal(-201, 400), {
      calls: [{ target: 'stage', options: { block: 'start' } }],
      margin: '72px',
    });
    assert.equal(measureReveal(801, 400).calls.length, 1);
  });

  it('keeps the page still when at least half the available stage is visible', () => {
    assert.deepEqual(measureReveal(-200, 400), { calls: [], margin: '' });
    assert.deepEqual(measureReveal(400, 1_000), { calls: [], margin: '' });
    assert.deepEqual(measureReveal(50, 400), { calls: [], margin: '' });
  });
});

describe('a rail marker focused under the sticky band', () => {
  // 1440x900: the band spans the grid at x 96-1344, the step buttons' bar is centred at 400-1040, and
  // the rail is the right-hand column.
  const parts: Record<string, { top: number; bottom: number; left: number; right: number }> = {
    '.prl-replay__transport-column': { top: 77, bottom: 147, left: 96, right: 1344 },
    '.prl-replay__transport': { top: 77, bottom: 147, left: 400, right: 1040 },
  };
  const replay = {
    querySelector: (selector: string) =>
      parts[selector] === undefined ? null : { getBoundingClientRect: () => parts[selector] },
  } as unknown as Element;
  const rail = { left: 1100, right: 1320 };

  it('clears the band where it covers the rail beyond the step buttons (REGRESSION)', () => {
    assert.equal(railFocusTop(replay, rail, 77, 12), 159);
  });

  it('clears only the header when the band does not cover the marker', () => {
    assert.equal(railFocusTop(replay, { left: 1350, right: 1400 }, 77, 12), 77);
    assert.equal(railFocusTop(null, rail, 77, 12), 77);
  });

  it('ignores a band that has not reached its sticky top', () => {
    const below = {
      querySelector: () => ({
        getBoundingClientRect: () => ({ ...parts['.prl-replay__transport-column'], top: 300 }),
      }),
    } as unknown as Element;
    assert.equal(railFocusTop(below, rail, 77, 12), 77);
  });
});

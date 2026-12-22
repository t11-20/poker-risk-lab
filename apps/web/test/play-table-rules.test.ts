/**
 * The play screen's action row and Coach rail, held as the rules that fixed them. Each figure is what
 * Chrome measured on `/play?state=decision`.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  atRuleBodies,
  conditionsOf,
  declarationsOf,
  ruleValue as value,
  withMedia,
} from '../../../packages/ui/test/support/css-math.ts';

const STYLES = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'styles');
const css = readFileSync(join(STYLES, 'play.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');

const NARROW_COLUMN = '@container prl-play-column (width < 46rem)';
const WIDE_COLUMN = '@container prl-play-column (min-width: 46rem)';

it('shows revealed hands in the band on short wide tables', () => {
  const wide = atRuleBodies(css, WIDE_COLUMN);
  const short = atRuleBodies(wide, '@media (height < 50em)');
  const shownHands = '.prl-play__showdown:has(> .prl-card-row:not(.prl-play__showdown-board))';
  assert.equal(value(short, shownHands, 'display'), 'flex');
  assert.equal(value(short, '.prl-play__showdown-pot', 'display'), 'none');
  assert.equal(value(short, '.prl-play__showdown-board', 'display'), 'none');
  assert.equal(value(css, '.prl-play__showdown', 'display'), 'none');
  // Auto-placed, the hands went into the plate's column beside the controls.
  assert.match(
    wide,
    /\.prl-play__decision > \.prl-play__showdown,\s*\.prl-play__decision > \.prl-play__decision-idle \{\s*grid-column: 2;/u,
  );
});

it('starts the shown cards at the same edge under their labels in a narrow column', () => {
  const narrow = atRuleBodies(css, NARROW_COLUMN);
  const row = '.prl-play__showdown > .prl-card-row';
  assert.equal(value(narrow, row, 'flex-basis'), '100%');
  assert.equal(value(narrow, row, 'flex-direction'), 'column');
  assert.equal(value(narrow, row, 'align-items'), 'flex-start');
});

it('keeps a lifted winning card clear of the label stacked above it', () => {
  const components = readFileSync(
    join(STYLES, '..', '..', '..', '..', 'packages', 'ui', 'src', 'styles', 'components.css'),
    'utf8',
  ).replace(/\/\*[\s\S]*?\*\//gu, '');
  assert.equal(value(components, '.prl-card--highlighted', 'translate'), '0 calc(var(--prl-space-3) * -1)');
  const row = '.prl-play__showdown > .prl-card-row';
  assert.equal(
    value(atRuleBodies(css, NARROW_COLUMN), row, 'gap'),
    'calc(var(--prl-space-3) + var(--prl-space-1))',
  );
});

it('aligns a lone Review and widens the bust callout only in a wide play band', () => {
  const wide = atRuleBodies(css, WIDE_COLUMN);
  const action = '.prl-play__decision .prl-action-bar__idle-action';
  assert.equal(value(wide, action, 'margin-inline-start'), 'auto');
  assert.equal(value(css, action, 'margin-inline-start'), undefined);
  assert.equal(value(wide, '.prl-play__decision > .prl-callout', 'max-width'), 'none');
});

it('puts the reading ahead of the figures at every play width (834 led with Equity and Price)', () => {
  const widths = {
    phone: ['(width < 37.5em)'],
    tablet: ['(min-width: 37.5em)'],
    rail: ['(min-width: 37.5em)', '(min-width: 56.25em)'],
  };
  for (const [name, conditions] of Object.entries(widths)) {
    const applied = withMedia(css, ...conditions);
    assert.equal(value(applied, '.prl-play__coach .prl-suggestion', 'order'), '-1', name);
    assert.ok(Number(value(applied, '.prl-play__coach .prl-coach__header', 'order')) < -1, name);
  }
});

describe('the sticky action row on a phone', () => {
  it('sizes each button on its label, so Fold, Call and Raise share one row when the words fit', () => {
    // The 8rem basis wrapped Raise onto a second row: a 169px sticky row at 390.
    assert.equal(
      value(atRuleBodies(css, NARROW_COLUMN), '.prl-play .prl-action-btn', 'flex'),
      '1 1 max-content',
    );
  });

  it('pins the row and reserves its scroll margin only when there is room for the sizer', () => {
    const tall = '(height > 34em)';
    const room = '@container prl-play-column (14rem <= width < 46rem)';
    const row = '.prl-play .prl-action-bar__actions';
    const field = '.prl-play .prl-sizer input';
    for (const conditions of [[NARROW_COLUMN], [NARROW_COLUMN, tall], [NARROW_COLUMN, room]]) {
      const applied = withMedia(css, ...conditions);
      assert.equal(value(applied, row, 'position'), undefined);
      assert.equal(value(applied, field, 'scroll-margin-block-end'), undefined);
    }
    const applied = withMedia(css, NARROW_COLUMN, tall, room);
    assert.equal(value(applied, row, 'position'), 'sticky');
    assert.ok(value(applied, field, 'scroll-margin-block-end'));
  });
});

describe('the Coach rail from 900px', () => {
  const RAIL = '@media (min-width: 56.25em)';

  const REPORT_RAIL = '.prl-play__coach:has(> .prl-play__coach-body > .prl-coach)';

  it('gives the Coach scroller the header clearance used for content and focus', () => {
    const rail = atRuleBodies(css, RAIL);
    assert.equal(value(css, '.prl-play', '--prl-play-sticky-top'), 'var(--prl-scroll-pad-start)');
    assert.equal(value(rail, '.prl-play__coach', 'inset-block-start'), 'var(--prl-play-sticky-top)');
    assert.match(value(rail, '.prl-play__coach', 'max-block-size') ?? '', /var\(--prl-play-sticky-top\)/u);
  });

  it('frames the scroller that holds the report, so a clipped rail still has a bottom edge', () => {
    // The border was on the card inside the scroller, so at 1440x900 the rail ended mid-sentence.
    const rail = atRuleBodies(css, RAIL);
    assert.equal(value(rail, '.prl-play__coach', 'overflow-y'), 'auto');
    assert.equal(value(rail, REPORT_RAIL, 'border'), '1px solid var(--prl-line)');
    assert.equal(value(rail, REPORT_RAIL, 'scrollbar-gutter'), 'stable');
    // The card is the body's child, not the rail's, so a `> .prl-coach` rule would match nothing.
    assert.equal(value(rail, '.prl-play__coach-body > .prl-coach', 'border'), '0');
  });

  it('leaves the skeleton and the empty states unframed, which would put their text on the frame', () => {
    assert.equal(value(atRuleBodies(css, RAIL), '.prl-play__coach', 'border'), undefined);
  });
});

it('hides the empty Coach until the layout has a rail in the lobby, undealt and error states', () => {
  const stacked = atRuleBodies(css, '@media (width < 56.25em)');
  const hidden =
    /\.prl-play__stage:is\(([^)]+)\)\s+\.prl-play__coach:has\(> \.prl-play__coach-body > \.prl-empty\)\s*\{\s*display: none;/u.exec(
      stacked,
    );
  const states = [...(hidden?.[1] ?? '').matchAll(/\[data-state="([^"]+)"\]/gu)].map((match) => match[1]);
  assert.deepEqual(states, ['idle', 'undealt', 'error']);
});

const PHONE = ['(width < 37.5em)', '(width < 56.25em)', '(width < 37.5em) and (scripting: enabled)'];
const PHONE_NO_SCRIPT = ['(width < 37.5em)', '(width < 56.25em)', '(scripting: none)'];
const TABLET = ['(min-width: 37.5em)', '(width < 56.25em)', '(37.5em <= width < 56.25em)'];
const RAIL = ['(min-width: 37.5em)', '(min-width: 56.25em)'];
const TABLET_NO_SCRIPT = [...TABLET, '(scripting: none)'];
const RAIL_NO_SCRIPT = [...RAIL, '(scripting: none)'];
const BANDS = {
  phone: PHONE,
  'phone without scripts': PHONE_NO_SCRIPT,
  tablet: TABLET,
  'tablet without scripts': TABLET_NO_SCRIPT,
  rail: RAIL,
  'rail without scripts': RAIL_NO_SCRIPT,
};
const EMPTY_COACH = '.prl-play__coach:has(> .prl-play__coach-body > .prl-empty)';
const HAND_OVER = `[data-state="complete"] ${EMPTY_COACH}`;

/** A selector list split at its top-level commas, so `:is(a, b)` stays one selector. */
const selectorsOf = (list: string): string[] => list.split(/,(?![^()]*\))/u).map((part) => part.trim());

/** Every selector whose subject is the Coach itself and that sets `display: none`. */
const coachHides = (sheet: string): string[] =>
  [...sheet.matchAll(/([^{}]+)\{([^{}]*)\}/gu)]
    .filter(([, , body = '']) => /(?:^|;)\s*display:\s*none\s*(?:;|$)/u.test(body))
    .flatMap(([, list = '']) => selectorsOf(list))
    .filter((selector) =>
      /\.prl-play__coach(?![\w-])[^\s>+~]*$/u.test(selector.replace(/\([^()]*\)/gu, '()')),
    );

describe('the hand-over Coach card from 600px', () => {
  it('hides it only where it would stack under the outcome note', () => {
    assert.equal(declarationsOf(withMedia(css, ...TABLET), HAND_OVER).get('display'), 'none');
    for (const band of [PHONE, PHONE_NO_SCRIPT, RAIL]) {
      assert.equal(
        declarationsOf(withMedia(css, ...band), HAND_OVER).get('display'),
        undefined,
        band.join(' '),
      );
    }
  });

  it('keeps a complete Coach with content visible from 600px to 899px', () => {
    const tablet = withMedia(css, ...TABLET);
    const hides = coachHides(tablet);
    assert.ok(hides.includes(HAND_OVER), 'the sweep includes the empty hand-over card');
    assert.equal(declarationsOf(tablet, '.prl-play__coach').get('display'), 'grid');
    assert.deepEqual(
      hides.filter((selector) => !selector.endsWith(EMPTY_COACH)),
      [],
      'a complete Coach without an empty card must stay visible',
    );
  });

  it('keeps the complete Coach visible in the 56.25em rail', () => {
    assert.deepEqual(coachHides(atRuleBodies(css, '@media (min-width: 56.25em)')), []);
    const rail = withMedia(css, ...RAIL);
    assert.equal(declarationsOf(rail, '.prl-play__coach').get('display'), 'grid');
    assert.deepEqual(coachHides(rail), []);
  });
});

describe('one way to the hand review at each width', () => {
  const LINK = '.prl-play__coach .prl-play__coach-review';
  const CLOSED_LINK = '.prl-play__coach[data-open="false"] .prl-play__coach-review';
  const NOTE = '.prl-play__coach-review-note';
  const BAND_LINK = '.prl-play__band-review';
  const OPEN_BAND_LINK = '.prl-play__stage:has(> .prl-play__coach[data-open="true"]) .prl-play__band-review';

  it('styles the link and the note with these rules and no others', () => {
    const selectors = [...css.matchAll(/([^{}@]+)\{/gu)]
      .flatMap(([, list = '']) => selectorsOf(list))
      .filter((selector) => /prl-play__(?:coach|band)-review/u.test(selector));
    assert.deepEqual([...new Set(selectors)].sort(), [CLOSED_LINK, LINK, NOTE, OPEN_BAND_LINK].sort());
  });

  const reviewOffers = (band: readonly string[], open: boolean): string[] => {
    const sheet = withMedia(css, ...band);
    const offers: string[] = [];
    const bandLink = declarationsOf(sheet, BAND_LINK, ...(open ? [OPEN_BAND_LINK] : []));
    if (bandLink.get('display') !== 'none' && bandLink.get('visibility') !== 'hidden') {
      offers.push('band link');
    }
    if (declarationsOf(sheet, HAND_OVER).get('display') === 'none') return offers;
    const linkShown = declarationsOf(sheet, LINK).get('display') !== 'none';
    const hidden = open ? undefined : declarationsOf(sheet, CLOSED_LINK).get('visibility');
    if (linkShown && hidden !== 'hidden') offers.push('link');
    if (declarationsOf(sheet, NOTE).get('display') !== 'none') offers.push('note');
    return offers;
  };

  it('gives the open phone sheet the only review link, keeping the band button’s space', () => {
    assert.deepEqual(reviewOffers(PHONE, true), ['link']);
    const phone = withMedia(css, ...PHONE);
    assert.equal(declarationsOf(phone, OPEN_BAND_LINK).get('visibility'), 'hidden');
    assert.equal(declarationsOf(phone, OPEN_BAND_LINK).get('display'), undefined);
  });

  it('leaves the band’s button the only link at every width without scripts', () => {
    assert.deepEqual(reviewOffers(PHONE_NO_SCRIPT, false), ['band link']);
    assert.deepEqual(reviewOffers(TABLET_NO_SCRIPT, false), ['band link']);
    assert.deepEqual(reviewOffers(RAIL_NO_SCRIPT, false), ['band link', 'note']);
  });

  it('keeps the closed sheet’s link out of the tab order while the band shows its own', () => {
    assert.deepEqual(reviewOffers(PHONE, false), ['band link']);
    const closed = atRuleBodies(css, '@media (width < 37.5em) and (scripting: enabled)');
    assert.equal(declarationsOf(closed, CLOSED_LINK).get('visibility'), 'hidden');
  });

  it('leaves the band’s button the only link from 600px, with the note on the rail', () => {
    for (const open of [false, true]) {
      assert.deepEqual(reviewOffers(TABLET, open), ['band link']);
      assert.deepEqual(reviewOffers(RAIL, open), ['band link', 'note']);
    }
  });

  it('names only conditions the sheet has, so a renamed query cannot drop out of a band', () => {
    const conditions = conditionsOf(css);
    for (const [name, band] of Object.entries(BANDS)) {
      for (const condition of band) assert.ok(conditions.includes(condition), `${name}: ${condition}`);
    }
  });
});

it('emphasizes the changing hint in the live table panel', () => {
  const hint = '.prl-play__connection--live .prl-play__connection-hint';
  assert.equal(value(css, hint, 'color'), 'var(--prl-text)');
  assert.equal(value(css, hint, 'font-weight'), 'var(--prl-weight-medium)');
});

it('lets the finished-hand cards meet the edge of the play column', () => {
  const callout = '.prl-play__table > .prl-callout';
  assert.equal(value(css, callout, 'max-width'), 'none');
  assert.equal(value(css, callout, 'border-radius'), 'var(--prl-radius-3)');
  const stacked = atRuleBodies(css, '@media (width < 56.25em)');
  assert.equal(value(stacked, '.prl-play__coach-body > .prl-empty', 'max-width'), 'none');
});

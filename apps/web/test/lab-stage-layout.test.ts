/**
 * The Lab scenario around a decision: controls that fit beside the table, a felt that stops asking once
 * the reader has answered, tiles and glossary that use the width they get, and a profile's sixteen
 * axes in two columns of eight.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { scenarios } from '@prl/content';
import { conditionalBlocks, declarationsOf, withMedia } from '../../../packages/ui/test/support/css-math.ts';
import { decidedView, scenarioToPlayerView } from '../src/lib/scenario-view.ts';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const css = (path: string): string => read(path).replace(/\/\*[\s\S]*?\*\//gu, '');
const lab = css('../src/styles/lab.css');
const legends = css('../src/styles/legends.css');
const stageSource = read('../src/components/ScenarioStage.tsx');
const tokens = css('../../../packages/ui/src/styles/tokens.css');
const components = css('../../../packages/ui/src/styles/components.css');

/** A `--prl-space-*` token in rem, read off the real scale. */
function space(name: string): number {
  const value = new RegExp(`--prl-space-${name}:\\s*([\\d.]+)rem;`, 'u').exec(tokens)?.[1];
  assert.ok(value !== undefined, `no --prl-space-${name}`);
  return Number(value);
}

/** The one block of `sheet` whose condition is `condition`, applied, so a missing block fails loudly. */
function under(sheet: string, condition: string): string {
  assert.ok(
    conditionalBlocks(sheet).some((block) => block.condition === condition),
    `no ${condition} block was read`,
  );
  return withMedia(sheet, condition);
}

/** The stage width, in rem, at which `columns` verdict tracks fit inside the panel. */
function fits(columns: number): number {
  const track = Number(
    /minmax\(min\(100%, ([\d.]+)rem\)/u.exec(
      declarationsOf(withMedia(lab), '.prl-stage__ev').get('grid-template-columns') ?? '',
    )?.[1],
  );
  const gap = space(
    /var\(--prl-space-(\d+)\)/u.exec(
      declarationsOf(withMedia(lab), '.prl-stage__ev').get('gap') ?? '',
    )?.[1] ?? '',
  );
  const pad = space(
    /var\(--prl-space-(\d+)\)/u.exec(
      declarationsOf(withMedia(components), '.prl-panel').get('padding') ?? '',
    )?.[1] ?? '',
  );
  // The panel's 1px border each side, in rem.
  const chrome = 2 * pad + 2 / 16;
  return columns * track + (columns - 1) * gap + chrome;
}

describe('the decision controls inside the Lab panel', () => {
  it('drops the bar’s own box, because the panel already frames it', () => {
    const bar = declarationsOf(withMedia(lab), '.prl-stage .prl-action-bar');
    assert.equal(bar.get('padding'), '0');
    assert.equal(bar.get('border'), '0');
  });

  it('gives the slider a row of its own, so it keeps its travel in the 25rem column', () => {
    assert.equal(declarationsOf(withMedia(lab), '.prl-stage .prl-sizer__slider').get('flex-basis'), '100%');
  });

  it('sets the pot beside the cards only in the side column, so a full-width panel keeps them apart', () => {
    const side = under(lab, '@container prl-stage (min-width: 72rem)');
    for (const selector of ['.prl-stage .prl-action-bar__price', '.prl-stage .prl-hand-glance']) {
      assert.equal(declarationsOf(side, selector).get('flex'), '0 1 auto', selector);
      assert.equal(declarationsOf(withMedia(lab), selector).get('flex'), undefined, selector);
    }
  });

  it('starts the Pot and Your cards labels on one line beside each other', () => {
    const side = under(lab, '@container prl-stage (min-width: 72rem)');
    for (const selector of ['.prl-stage .prl-action-bar__price', '.prl-stage .prl-hand-glance']) {
      // Centred, the shorter Pot block sat 14px below the Your cards label at 1280 and 1440.
      assert.equal(declarationsOf(side, selector).get('align-self'), 'flex-start', selector);
    }
  });

  it('keeps the chosen action in view beside the felt once committed, and only then', () => {
    const selector = '.prl-stage__spot > :has(.prl-stage__chosen)';
    const side = declarationsOf(under(lab, '@container prl-stage (min-width: 72rem)'), selector);
    assert.equal(side.get('position'), 'sticky');
    assert.match(side.get('inset-block-start') ?? '', /var\(--prl-sticky-header-h\)/u);
    assert.equal(declarationsOf(withMedia(lab), selector).get('position'), undefined, 'sticky when stacked');
    const stage = readFileSync(new URL('../src/components/ScenarioStage.tsx', import.meta.url), 'utf8');
    assert.match(stage, /className="prl-stage__chosen"/u, 'the class the sticky rule keys on is gone');
  });
});

describe('the felt after a decision', () => {
  const tables = scenarios().map((scenario) => ({ id: scenario.id, table: scenarioToPlayerView(scenario) }));

  it('names no seat to act once the reader has committed (REGRESSION)', () => {
    let waiting = 0;
    for (const { id, table } of tables) {
      assert.ok(table !== null, `${id} did not stage`);
      if (table.view.toAct !== null) waiting += 1;
      const decided = decidedView(table.view);
      assert.equal(decided.toAct, null, id);
      assert.deepEqual(
        decided.seats.filter((seat) => seat.isToAct),
        [],
        `${id} still outlines a seat to act`,
      );
      // Everything else about the table is the stated situation and stays.
      assert.deepEqual(
        decided.seats.map(({ isToAct: _, ...rest }) => rest),
        table.view.seats.map(({ isToAct: _, ...rest }) => rest),
        id,
      );
      assert.equal(decided.amountToCall, table.view.amountToCall, id);
    }
    assert.ok(
      waiting >= 30,
      `only ${String(waiting)} scenario(s) had a seat to act; a sweep of nothing passes`,
    );
  });

  it('draws the decided view only after the commit', () => {
    assert.match(stageSource, /view=\{committed === null \? view : decidedView\(view\)\}/u);
  });
});

describe('the reveal uses the width it gets', () => {
  it('sizes the verdict tiles so five go three and two, never four and one, and start their values level', () => {
    const tiles = declarationsOf(withMedia(lab), '.prl-stage__ev');
    assert.equal(tiles.get('grid-template-columns'), 'repeat(auto-fit, minmax(min(100%, 14rem), 1fr))');
    assert.equal(declarationsOf(withMedia(lab), '.prl-stage__ev-row').get('align-content'), 'start');
  });

  it('keeps each fold-assumption tile’s value under its name when the row stretches the tile', () => {
    // Stretched beside two-line Fold and Call tiles at 1440, a one-line value sat 12px lower than theirs.
    assert.equal(declarationsOf(withMedia(lab), '.prl-fold-input__row').get('align-content'), 'start');
  });

  it('sets five tiles three and two exactly where auto-fit would leave one alone under four', () => {
    const band = conditionalBlocks(lab).filter((block) =>
      block.body.includes('.prl-stage__ev:has(> :nth-child(5)) {'),
    );
    assert.equal(band.length, 1, 'one block should even out five tiles');
    assert.equal(
      band[0]?.condition,
      `@container prl-stage (${String(fits(4))}rem <= width < ${String(fits(5))}rem)`,
    );
    assert.equal(
      declarationsOf(withMedia(lab, band[0]?.condition ?? ''), '.prl-stage__ev:has(> :nth-child(5))').get(
        'grid-template-columns',
      ),
      'repeat(3, minmax(0, 1fr))',
    );
  });

  it('lets the fifth tile take the row where only two tracks fit, rather than half of it', () => {
    const selector = '.prl-stage__ev > :nth-child(5):last-child';
    const band = conditionalBlocks(lab).filter((block) => block.body.includes(selector));
    assert.equal(band.length, 1, 'one block should widen a lone fifth tile');
    assert.equal(
      band[0]?.condition,
      `@container prl-stage (${String(fits(2))}rem <= width < ${String(fits(3))}rem)`,
    );
    assert.equal(
      declarationsOf(withMedia(lab, band[0]?.condition ?? ''), selector).get('grid-column'),
      '1 / -1',
    );
  });

  it('sets the glossary in two columns whose rows keep their hairlines level', () => {
    const glossary = declarationsOf(
      under(lab, '@container prl-stage (min-width: 64rem)'),
      '.prl-stage__glossary',
    );
    assert.equal(glossary.get('grid-template-columns'), 'repeat(2, minmax(0, 1fr))');
    assert.equal(glossary.get('max-width'), 'none');
    assert.equal(glossary.get('align-items'), undefined, 'start would set paired hairlines at two heights');
    assert.equal(
      declarationsOf(withMedia(lab), '.prl-stage__glossary-row').get('align-content'),
      'start',
      'a stretched row would spread its extra height between the term and its definition',
    );
  });

  it('weights the read-first columns toward the assumptions, which run to the panel’s edge', () => {
    const wide = under(lab, '(min-width: 80em)');
    assert.equal(
      declarationsOf(wide, '.prl-stage__assumptions').get('grid-template-columns'),
      'minmax(0, 2fr) minmax(0, 3fr)',
    );
    assert.equal(declarationsOf(wide, '.prl-stage__assumptions .prl-assumptions').get('max-width'), 'none');
  });
});

describe('a profile’s sixteen axes', () => {
  it('runs down two explicit columns of eight from 50em', () => {
    const wide = declarationsOf(under(legends, '(min-width: 50em)'), '.prl-legend-traits');
    assert.equal(wide.get('grid-auto-flow'), 'column');
    assert.equal(wide.get('grid-template-rows'), 'repeat(8, auto)');
    assert.equal(wide.get('grid-template-columns'), 'repeat(2, minmax(0, 1fr))');
    const last = declarationsOf(under(legends, '(min-width: 50em)'), '.prl-legend-traits__row:nth-child(8n)');
    assert.equal(last.get('border-block-end'), '0');
    assert.equal(declarationsOf(withMedia(legends), '.prl-legend-traits__row').get('align-content'), 'start');
  });

  it('spaces rows once, by their padding, not by a grid gap on top of it', () => {
    assert.equal(declarationsOf(withMedia(legends), '.prl-legend-traits').get('gap'), undefined);
  });
});

describe('the decision reveal', () => {
  it('aligns the bottoms of the two half-width panels when they share a row', () => {
    const wide = under(lab, '@container prl-stage (min-width: 64rem)');
    assert.equal(declarationsOf(wide, '.prl-stage__reveal > .prl-stage__half').get('align-self'), 'stretch');
  });

  it('puts the next step before the optional detail, and the full analysis last (REGRESSION)', () => {
    // On a 390px phone "Next scenario" sat 6,500px below the result, under every panel here.
    const order = [
      'title="What your choice was worth"',
      'title="The reasoning"',
      'title="Ways this spot is commonly misread"',
      '<Onward ',
      'title="Optional detail"',
      '<Detail summary="How the verdict works">',
      '<FoldEquityControl',
      '<Detail summary="Terms used here">',
      '<CoachPanel',
    ].map((mark) => {
      assert.equal(stageSource.split(mark).length, 2, `${mark} is on the page once`);
      return stageSource.indexOf(mark);
    });
    assert.deepEqual(
      order,
      [...order].sort((a, b) => a - b),
    );
  });

  it('closes only the optional detail, never the assumptions or the full analysis', () => {
    const closed = stageSource.slice(
      stageSource.indexOf('title="Optional detail"'),
      stageSource.indexOf('<CoachPanel'),
    );
    assert.equal(closed.split('<Detail ').length - 1, 2);
    assert.equal(closed.split('</Panel>').length - 1, 1, 'the panel ends before the full analysis');
    const open = stageSource.replace(closed, '');
    assert.doesNotMatch(open, /<Detail |<details/u, 'something outside the optional detail is closed');
    assert.match(open, /<AssumptionList/u);
    assert.match(read('../src/components/Detail.tsx'), /<details className="prl-disclose">/u);
    const first = declarationsOf(withMedia(lab), '.prl-stage__details .prl-disclose:first-child');
    assert.equal(first.get('border-block-start'), '0', 'the first line doubles the panel title’s own');
  });

  it('keeps the Coach heading at the other Lab panels’ title size', () => {
    for (const [css, title] of [
      [components, '.prl-panel__title'],
      [lab, '.prl-stage .prl-coach__title'],
    ] as const) {
      assert.equal(declarationsOf(withMedia(css), title).get('font-size'), 'var(--prl-type-heading)');
    }
    for (const [, selector = '', body = ''] of lab.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
      if (!selector.includes('.prl-panel__title')) continue;
      const fontSize = declarationsOf(
        `${selector}{${body}}`,
        ...selector.split(',').map((s) => s.trim()),
      ).get('font-size');
      assert.ok(fontSize === undefined || fontSize === 'var(--prl-type-heading)', selector.trim());
    }
  });
});

describe('the Lab table spine on a phone', () => {
  it('tightens the spine column gap below 37.5em, as the replay does', () => {
    const phone = under(lab, '(width < 37.5em)');
    assert.equal(
      declarationsOf(phone, '.prl-stage .prl-table__spine').get('column-gap'),
      'var(--prl-space-3)',
    );
    assert.equal(declarationsOf(withMedia(lab), '.prl-stage .prl-table__spine').get('column-gap'), undefined);
  });
});

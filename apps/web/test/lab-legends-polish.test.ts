import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { it } from 'node:test';
import { scenarios } from '@prl/content';
import type { HandComparison } from '@prl/contracts';
import { parseCards } from '@prl/poker-engine';
import { buildCoachReport, exactRange } from '@prl/poker-math';
import { type Context, createElement, type ReactElement, type ReactNode } from 'react';
import { scoreDecisionQuality } from '../../../packages/poker-ai/src/comparison.ts';
import { declarationsOf, withMedia } from '../../../packages/ui/test/support/css-math.ts';
import type { ActionDistributionProps } from '../src/components/ActionDistribution.tsx';
import type { LegendCardProps } from '../src/components/LegendCard.tsx';
import type { ScenarioFiltersProps } from '../src/components/ScenarioFilters.tsx';
import type { SpotEditorProps } from '../src/components/SpotEditor.tsx';
import { LEGEND_PROFILES_FIXTURE } from '../src/fixtures/legends.ts';
import { optionsFor } from '../src/lib/lab-filters.ts';
import { topicLabel } from '../src/lib/lab-labels.ts';
import type { ReportState } from '../src/lib/use-spot-report.ts';
import { importPage, markup } from './page-render.ts';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const css = (path: string): string => read(path).replace(/\/\*[\s\S]*?\*\//gu, '');
const lab = css('../src/styles/lab.css');
const legends = css('../src/styles/legends.css');
const components = css('../../../packages/ui/src/styles/components.css');
const stage = read('../src/components/ScenarioStage.tsx');
const { demoHandComparison } = await import('../src/lib/legends-data.ts');

const { PostHandComparison } = await importPage<{
  PostHandComparison(props: { comparison: HandComparison }): ReactElement;
}>('../src/components/PostHandComparison.tsx');
const { ScenarioFilters } = await importPage<{
  ScenarioFilters(props: ScenarioFiltersProps): ReactElement;
}>('../src/components/ScenarioFilters.tsx');
const { default: SpotsPage } = await importPage<{ default(): ReactElement }>('../src/app/lab/spots/page.tsx');
const { ActionDistribution } = await importPage<{
  ActionDistribution(props: ActionDistributionProps): ReactElement;
}>('../src/components/ActionDistribution.tsx');
const { LegendCard } = await importPage<{ LegendCard(props: LegendCardProps): ReactElement }>(
  '../src/components/LegendCard.tsx',
);
const { AnalysisBody, SpotEditor } = await importPage<{
  AnalysisBody(props: { state: ReportState; waiting: string | null }): ReactNode;
  SpotEditor(props: SpotEditorProps): ReactElement;
}>('../src/components/SpotEditor.tsx');
const { SearchParamsContext } = createRequire(import.meta.url)(
  'next/dist/shared/lib/hooks-client-context.shared-runtime',
) as { SearchParamsContext: Context<URLSearchParams | null> };

it('shows the learner’s two named cards beside the community cards', () => {
  const comparison = { ...demoHandComparison(), holeCards: ['Qs', 'Jc'] };
  const html = markup(createElement(PostHandComparison, { comparison }));
  const situation = /<div class="prl-legend-situation">([\s\S]*?)<\/div>/u.exec(html)?.[1] ?? '';
  const cardsByRow = Array.from(
    situation.matchAll(/<figcaption[^>]*>([^<]+)<\/figcaption>(.*?)<\/figure>/gu),
    ([, label, row]) => [
      label,
      Array.from((row ?? '').matchAll(/aria-label="([^"]+)"/gu), ([, card]) => card),
    ],
  );
  assert.deepEqual(cardsByRow, [
    ['Your cards', ['queen of spades', 'jack of clubs']],
    [
      'Community cards',
      ['king of diamonds', 'seven of hearts', 'two of hearts', 'ten of spades', 'three of diamonds'],
    ],
  ]);
});

it('still shows the learner’s cards when the hand ended before the flop', () => {
  const comparison = { ...demoHandComparison(), holeCards: ['As', 'Jd'], board: [] };
  const html = markup(createElement(PostHandComparison, { comparison }));
  assert.match(
    html,
    /Your cards<\/figcaption>.*?aria-label="ace of spades".*?aria-label="jack of diamonds"/su,
  );
  assert.match(html, /Community cards<\/figcaption>.*?No community cards were dealt/su);
});

it('shows the community cards when the learner’s cards are unavailable', () => {
  const comparison = { ...demoHandComparison(), holeCards: null };
  const html = markup(createElement(PostHandComparison, { comparison }));
  assert.doesNotMatch(html, /Your cards<\/figcaption>/u);
  assert.doesNotMatch(html, /prl-legend-situation/u);
  assert.match(html, /Community cards<\/figcaption>.*?aria-label="king of diamonds"/su);
});

it('shows the regenerated demo with the learner’s ace and king of hearts', () => {
  const html = markup(createElement(PostHandComparison, { comparison: demoHandComparison() }));
  assert.match(html, /Your cards<\/figcaption>.*?aria-label="ace of hearts".*?aria-label="king of hearts"/su);
});

it('shows the pre-run-out value shortfall once, with its benchmark in the note', () => {
  const comparison = demoHandComparison();
  const html = markup(createElement(PostHandComparison, { comparison }));
  const metric = (part: string): string[] =>
    [
      ...part.matchAll(
        /<div class="prl-metric[^"]*"[^>]*>\s*<span[^>]*>Expected value given up<\/span>[\s\S]*?<\/div>/gu,
      ),
    ].map(([body]) => {
      assert.doesNotMatch(body, /prl-metric__delta/u);
      assert.match(body, /prl-metric__unit[^>]*>units<\/span>/u);
      assert.match(body, /prl-metric__note[^>]*>Against the Coach’s reading/u);
      const value = /prl-metric__value[^>]*>(\d+\.\d)<\/span>/u.exec(body)?.[1];
      assert.ok(value !== undefined, `not an unsigned figure: ${body}`);
      return value;
    });
  // "Given up" carries the direction, so the figure is the unsigned shortfall the prose names.
  const shortfall = (evGivenUp: number): string => Math.max(0, -evGivenUp).toFixed(1);

  const hand = shortfall(comparison.decisionQuality.evGivenUp);
  assert.notEqual(hand, '0.0', 'the demo hand gives up no value, so proves nothing');
  assert.ok(comparison.decisionQuality.note.includes(`gave up ${hand} units against the Coach’s reading`));
  const panel = /prl-legend-outcome__quality[\s\S]*?<\/section>/u.exec(html)?.[0] ?? '';
  assert.deepEqual(metric(panel), [hand], 'the Decision quality panel');

  const blocks = html.split('<li class="prl-legend-decision"').slice(1);
  assert.equal(blocks.length, comparison.decisions.length);
  const expected = comparison.decisions.map((decision) =>
    decision.userDecisionQuality === null ? [] : [shortfall(decision.userDecisionQuality.evGivenUp)],
  );
  assert.ok(new Set(expected.flat()).size > 1, 'the demo does not distinguish the decision figures');
  assert.deepEqual(
    blocks.map((block) => metric(block)),
    expected,
  );
});

it('renders 0.0 units given up when the AA shove beats the Coach reading against KK', () => {
  const bigBlind = 20;
  const analysis = buildCoachReport({
    heroCards: parseCards('Ah Ad'),
    board: [],
    street: 'preflop',
    opponents: [{ label: 'an opponent', range: exactRange(parseCards('Kc Kd')) }],
    pot: 30,
    contestablePot: 30,
    toCall: 10,
    heroCommittedThisStreet: 10,
    heroStack: 390,
    opponentStacks: [{ behind: 380, committedThisStreet: 20 }],
    bigBlind,
    samples: 12_000,
    seed: 20261209,
  });
  const reading = scoreDecisionQuality({ analysis, chosenAction: { type: 'raise', to: 60 }, bigBlind });
  assert.deepEqual(analysis.suggestion.sizeRange, { min: 40, max: 60 });
  assert.equal(reading.band, 'consistent-with-analysis');
  assert.equal(reading.evGivenUp, 0);

  const chosenAction = { type: 'raise', to: 400 } as const;
  const quality = scoreDecisionQuality({ analysis, chosenAction, bigBlind });
  assert.ok(quality.chosenEv > quality.bestAvailableEv, 'the shove must beat the reading');

  const comparison: HandComparison = {
    ...demoHandComparison(),
    decisions: [
      {
        sequence: 1,
        street: analysis.street,
        potBefore: analysis.potTotal,
        toCall: analysis.toCall,
        userAction: { action: chosenAction.type, to: chosenAction.to },
        modelAction: null,
        modelReasoning: null,
        analysis,
        alternatives: [],
        userDecisionQuality: quality,
        commentary: '',
      },
    ],
  };
  const html = markup(createElement(PostHandComparison, { comparison }));
  const decisionHtml = html.slice(html.indexOf('<li class="prl-legend-decision"'));
  const metric = /Expected value given up<\/span>([\s\S]*?)<\/div>/u.exec(decisionHtml)?.[1] ?? '';
  const displayed = /class="prl-metric__value"[^>]*>([^<]+)<\/span>/u.exec(metric)?.[1];
  assert.equal(displayed, '0.0');
  assert.ok(
    metric.includes(
      'Against the Coach’s reading, priced before the run-out was known. ' +
        'The cards that came next cannot change this figure.',
    ),
  );
  assert.doesNotMatch(
    html,
    /best-priced action|best the analysis|best action the analysis|best of the actions/u,
  );
  assert.match(metric, /class="prl-metric__unit[^"]*"[^>]*>units<\/span>/u);
  const fold = scoreDecisionQuality({ analysis, chosenAction: { type: 'fold' }, bigBlind });
  const foldHtml = markup(
    createElement(PostHandComparison, { comparison: { ...comparison, decisionQuality: fold } }),
  );
  assert.match(foldHtml, /Materially off the row the Coach’s reading stands on<\/span>/u);
});

it('puts the Legends standfirst on the title line when its eyebrow precedes the title', () => {
  const desktop = withMedia(legends, '(min-width: 56.25em)');
  const standfirst = '.prl-legend-head:has(> .prl-eyebrow:first-child) > .prl-legend-head__standfirst';
  assert.equal(declarationsOf(desktop, standfirst).get('margin-block-start'), 'var(--prl-space-9)');
  const links = declarationsOf(withMedia(lab, '(width < 37.5em)'), '.prl-lab-shortcuts');
  assert.equal(links.get('gap'), declarationsOf(legends, '.prl-legend-nav').get('gap'));
});

it('lets wrapped head links abut at the 44px target pitch rather than adding a row gap', () => {
  assert.equal(declarationsOf(legends, '.prl-legend-nav').get('gap'), '0 var(--prl-space-7)');
  assert.equal(declarationsOf(lab, '.prl-lab-shortcuts').get('gap'), '0 var(--prl-space-7)');
});

it('recovers narrow reading room in Lab cards and empty states', () => {
  const narrow = '(width < 20em)';
  const empty = declarationsOf(withMedia(components, narrow), '.prl-empty');
  assert.equal(empty.get('padding-inline'), 'var(--prl-space-3)');
  const card = declarationsOf(withMedia(lab, narrow), '.prl-lab-card');
  assert.equal(card.get('padding-inline'), 'var(--prl-space-3)');
});

it('keeps every counted Topic option in the shared vocabulary and alphabetical order', () => {
  const selected = { topic: 'probability-and-equity', difficulty: 'any', street: 'any' };
  const catalog = scenarios().map((scenario) => ({ ...scenario, attempted: false }));
  const topics = optionsFor(catalog, selected, 'topic', topicLabel);
  const html = markup(
    createElement(ScenarioFilters, {
      topics,
      difficulties: [{ label: 'Intro', value: 'intro', count: 12 }],
      streets: [{ label: 'Turn', value: 'turn', count: 12 }],
      selected,
      matching: 12,
      totalAvailable: 36,
      anyCounts: { topic: 36, difficulty: 12, street: 12 },
      action: '/lab',
    }),
  );
  assert.deepEqual(
    [...html.matchAll(/<option value="any"[^>]*>([^<]+)<\/option>/gu)].map((m) => m[1]),
    ['All (36)', 'All (12)', 'All (12)'],
  );
  assert.match(html, /<legend[^>]*>Filters<\/legend>/u);
  const topicSelect = /<select[^>]*name="topic"[^>]*>([\s\S]*?)<\/select>/u.exec(html)?.[1] ?? '';
  const options = [...topicSelect.matchAll(/<option value="([^"]+)"([^>]*)>([^<]+)<\/option>/gu)];
  assert.deepEqual(
    options.slice(1).map(([, value, attributes, label]) => [value, attributes, label]),
    topics.map(({ value, label, count }) => [
      value,
      value === selected.topic ? ' selected=""' : '',
      `${label} (${count})`,
    ]),
  );
  const set = declarationsOf(withMedia(lab, '(width < 20em)'), '.prl-lab-filters__set');
  assert.equal(set.get('padding-inline'), 'var(--prl-space-3)');
});

it('uses the shared wrapping select for every Lab filter', () => {
  const html = markup(
    createElement(ScenarioFilters, {
      topics: [],
      difficulties: [],
      streets: [],
      selected: { topic: 'all', difficulty: 'all', street: 'all' },
      matching: 0,
      totalAvailable: 0,
      anyCounts: { topic: 0, difficulty: 0, street: 0 },
      action: '/lab',
    }),
  );
  assert.deepEqual(
    [...html.matchAll(/<span class="prl-select-wrap"><select[^>]* name="([^"]+)"/gu)].map((hit) => hit[1]),
    ['topic', 'difficulty', 'street'],
  );
});

it('wraps the visible value of the labelled start-from-scenario select', () => {
  const html = markup(createElement(SpotsPage));
  assert.match(html, /<label[^>]* for="prl-spot-start-from">Scenario<\/label>/u);
  assert.match(html, /<span class="prl-select-wrap"><select[^>]* id="prl-spot-start-from" name="from"/u);
});

it('keeps wrapped values in the native control and clear of the caret', () => {
  const shared = withMedia(components);
  const face = declarationsOf(shared, '.prl-select-wrap__value');
  assert.equal(declarationsOf(shared, '.prl-select-wrap').get('display'), 'grid');
  assert.equal(face.get('pointer-events'), 'none');
  assert.match(face.get('margin') ?? '', /calc\(var\(--prl-select-wrap-end\) \+ 1px\)/u);
  assert.equal(
    declarationsOf(shared, '.prl-select-wrap > .prl-select').get('padding-inline'),
    'var(--prl-select-wrap-start) var(--prl-select-wrap-end)',
  );
  assert.equal(declarationsOf(shared, '.prl-select-wrap > *').get('grid-area'), '1 / 1');
  assert.equal(
    declarationsOf(
      shared,
      '.prl-select-wrap > .prl-select:hover:not(:disabled) + .prl-select-wrap__value',
    ).get('background-color'),
    'var(--prl-surface-hover)',
  );
});

it('restores platform arrow clearance on wrapped selects in forced colors', () => {
  const forced = withMedia(components, '(forced-colors: active)');
  assert.equal(declarationsOf(forced, '.prl-select').get('appearance'), 'auto');
  assert.equal(declarationsOf(forced, '.prl-select-wrap').get('--prl-select-wrap-end'), 'var(--prl-space-6)');
});

it('tells a learner what to fill in below the blank Numbers status', () => {
  const html = markup(
    createElement(
      SearchParamsContext,
      { value: new URLSearchParams() },
      createElement(SpotEditor, { originals: {} }),
    ),
  );
  const numbers = /<section class="prl-spot-editor__result"[\s\S]*?<\/section>/u.exec(html)?.[0] ?? '';
  assert.match(numbers, /data-state="idle">No numbers yet/u);
  assert.match(numbers, /<p class="prl-note">Pick both of your hole cards\.<\/p>/u);
});

it('points back to marked fields when Numbers is idle without a waiting message', () => {
  const html = markup(
    createElement(AnalysisBody, { state: { kind: 'idle', previous: null }, waiting: null }),
  );
  assert.match(html, /<p class="prl-note">Check the marked fields\.<\/p>/u);
});

it('uses the same accent and equals glyph for a consistent priced decision', () => {
  const html = markup(createElement(PostHandComparison, { comparison: demoHandComparison() }));
  assert.match(html, /data-tone="accent"[^>]*><span[^>]*>=<\/span>Consistent with the analysis/u);
  assert.match(
    html,
    /data-tone="caution"[^>]*><span class="prl-chip__glyph" aria-hidden="true">≠<\/span>Slightly off the row the Coach’s reading stands on<\/span>/u,
  );
  assert.match(html, /Against the Coach’s reading at each decision\./u);
  assert.doesNotMatch(
    html,
    /best-priced action|best the analysis|best action the analysis|best of the actions/u,
  );
  assert.match(stage, /tone=\{consistent \? 'accent' : 'caution'\} glyph=\{consistent \? '=' : '≠'\}/u);
  assert.match(stage, /'Consistent with the analysis'/u);
  const profile = read('../src/app/legends/[profileId]/page.tsx');
  assert.match(profile, /<Chip>\{`Setting: \$\{difficulty\}`\}<\/Chip>/u);
});

it('groups the scenario intro and assumptions across a wide panel', () => {
  assert.match(stage, /className="prl-stage__assumptions"[^>]*>[\s\S]*?<AssumptionList/u);
  const wide = declarationsOf(withMedia(lab, '(min-width: 80em)'), '.prl-stage__assumptions');
  // Weighted toward the list, so the three-line intro does not leave a column of empty space.
  assert.equal(wide.get('grid-template-columns'), 'minmax(0, 2fr) minmax(0, 3fr)');
});

it('reuses the native choice size on editor radios, Legends radios and compare checkboxes', () => {
  const source = [
    read('../src/components/SpotEditor.tsx'),
    read('../src/components/DifficultyPicker.tsx'),
    read('../src/app/legends/compare/page.tsx'),
  ].join('\n');
  assert.match(source, /className="prl-choice__control"\s+type="radio"/u);
  assert.match(source, /className="prl-choice__control"\s+type="checkbox"/u);
  assert.match(source, /className="prl-choice__control prl-legend-difficulty__control"/u);
  assert.match(source, /className="prl-choice__control"\s+defaultChecked=\{profileIds/u);
  assert.equal(declarationsOf(legends, '.prl-legend-difficulty__control').get('align-self'), 'start');
});

it('uses the page gap alone before the first Legends section heading', () => {
  const section = declarationsOf(legends, '.prl-legend-head + .prl-legend-section > h2:first-child');
  assert.equal(section.get('margin-block-start'), '0');
});

it('marks each repeated bet and raise on both its bar segment and swatch', () => {
  const html = markup(
    createElement(ActionDistribution, {
      label: 'Action weights',
      entries: [
        { action: 'check', probability: 0.3 },
        { action: 'bet 60', probability: 0.3 },
        { action: 'bet 90', probability: 0.2 },
        { action: 'raise 180', probability: 0.1 },
        { action: 'raise 300', probability: 0.1 },
      ],
    }),
  );
  for (const series of ['b', 'c']) {
    for (const element of ['prl-bar__segment', 'prl-legend-dist__swatch']) {
      const markers = [
        ...html.matchAll(new RegExp(`class="${element} prl-fill" data-series="${series}"([^>]*)>`, 'gu')),
      ];
      assert.deepEqual(
        markers.map((match) => match[1]?.includes('data-repeat="true"')),
        [false, true],
      );
    }
  }
  const segment = declarationsOf(legends, '.prl-legend-dist .prl-bar__segment:not(:last-child)');
  assert.equal(segment.get('border-inline-end'), '2px solid var(--prl-surface-raised)');
});

it('draws every distribution fold, check, call, bet, raise, whatever order the style listed', () => {
  const html = markup(
    createElement(ActionDistribution, {
      label: 'Action weights',
      entries: [
        { action: 'raise to 520', probability: 0.4 },
        { action: 'call', probability: 0.25 },
        { action: 'raise to 900', probability: 0.15 },
        { action: 'fold', probability: 0.2 },
      ],
      modalAction: 'raise to 520',
    }),
  );
  const segments = [...html.matchAll(/class="prl-bar__segment prl-fill" data-series="(\w)"/gu)];
  assert.deepEqual(
    segments.map((match) => match[1]),
    ['f', 'a', 'c', 'c'],
  );
  const rows = [...html.matchAll(/prl-legend-dist__action">([^<]+)/gu)].map((match) => match[1]);
  assert.deepEqual(rows, ['fold', 'call', 'raise to 520', 'raise to 900']);
  assert.match(html, /raise to 520<span class="prl-legend-dist__most-likely"> — most likely/u);
  const repeats = [...html.matchAll(/class="prl-bar__segment[^>]*>/gu)].map((match) =>
    match[0].includes('data-repeat="true"'),
  );
  assert.deepEqual(repeats, [false, false, false, true]);

  const every = markup(
    createElement(ActionDistribution, {
      label: 'Action weights',
      entries: ['raise to 520', 'bet 90', 'check', 'call 40', 'fold'].map((action) => ({
        action,
        probability: 0.2,
      })),
    }),
  );
  assert.deepEqual(
    [...every.matchAll(/prl-legend-dist__action">([^<]+)/gu)].map((match) => match[1]),
    ['fold', 'check', 'call 40', 'bet 90', 'raise to 520'],
  );
});

it('keeps all six series and both repeated-size fill patterns pairwise distinct', () => {
  const selectors = [
    ...Array.from('abcdef', (series) => [components, `[data-series="${series}"]`] as const),
    ...Array.from(
      'bc',
      (series) => [legends, `.prl-legend-dist [data-series="${series}"][data-repeat="true"]`] as const,
    ),
  ];
  const patterns = new Map<string, string>();
  for (const [sheet, selector] of selectors) {
    const pattern = declarationsOf(sheet, selector).get('--prl-fill-pattern')?.replace(/\s+/gu, '');
    assert.ok(pattern, `${selector} needs a fill pattern`);
    assert.ok(!patterns.has(pattern), `${selector} has the same fill as ${patterns.get(pattern)}`);
    patterns.set(pattern, selector);
  }
});

it('caps the equity bar and price figures at the measure on Legends and Lab stages only', () => {
  const sheetsIn = (dir: string) =>
    readdirSync(new URL(dir, import.meta.url))
      .filter((name) => name.endsWith('.css'))
      .map((name) => [name, css(`${dir}${name}`)] as const);
  const sheets = [
    ...sheetsIn('../src/styles/'),
    ...sheetsIn('../src/app/'),
    ...sheetsIn('../../../packages/ui/src/styles/'),
  ];
  for (const expected of ['play.css', 'globals.css', 'base.css', 'components.css']) {
    assert.ok(
      sheets.some(([name]) => name === expected),
      `the sweep must include ${expected}`,
    );
  }
  const capped: string[] = [];
  for (const [name, sheet] of sheets) {
    for (const [, selector = '', body = ''] of sheet.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
      if (!/\.prl-(?:equity-bar|price__figures)(?![\w-])/u.test(selector)) continue;
      const cap = /(?:^|;)\s*max-(?:inline-size|width)\s*:\s*([^;]+)/u.exec(body)?.[1]?.trim();
      if (cap !== undefined) capped.push(`${name}: ${selector.replace(/\s+/gu, ' ').trim()} = ${cap}`);
    }
  }
  assert.deepEqual(capped.toSorted(), [
    'lab.css: .prl-stage :is(.prl-equity-bar, .prl-price__figures) = var(--prl-measure)',
    'legends.css: .prl-legend-page :is(.prl-equity-bar, .prl-price__figures) = var(--prl-measure)',
  ]);
});

it('sets the action legend flush with its bar and keeps it a list for VoiceOver', () => {
  const list = declarationsOf(legends, '.prl-legend-dist__legend');
  assert.equal(list.get('padding'), '0');
  assert.equal(list.get('list-style'), 'none');
  const html = markup(
    createElement(ActionDistribution, {
      label: 'Action weights',
      entries: [{ action: 'call', probability: 1 }],
    }),
  );
  assert.match(html, /<ul class="prl-legend-dist__legend" role="list">/u);
});

it('keeps each model-reasoning heading tight to its paragraph', () => {
  const comparison = demoHandComparison();
  const html = markup(createElement(PostHandComparison, { comparison }));
  const headings = html.match(/<h4>Why this model preferred that<\/h4>/gu) ?? [];
  assert.ok(headings.length > 0, 'the demo review shows no model reasoning');
  const tight = html.match(
    /<div class="prl-stack prl-stack--tight"><h4>Why this model preferred that<\/h4><p>[^<]+<\/p><\/div>/gu,
  );
  assert.equal(tight?.length, headings.length);
});

it('points each index radar to the spoke key on the profile page', () => {
  const profiles = LEGEND_PROFILES_FIXTURE.profiles;
  assert.ok(profiles.length > 0, 'no profiles to render');
  for (const profile of profiles) {
    const html = markup(createElement(LegendCard, { profile, difficulty: 'realistic' }));
    const figures = html.match(/<figure class="prl-stack prl-stack--tight">[\s\S]*?<\/figure>/gu) ?? [];
    const radar = figures.filter((figure) => figure.includes('prl-legend-radar'));
    assert.equal(radar.length, 1, `${profile.id}: one radar figure`);
    assert.match(
      radar[0] ?? '',
      /<figcaption class="prl-note">See Full profile for the spoke key\.<\/figcaption><\/figure>$/u,
    );
  }
});

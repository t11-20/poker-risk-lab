/**
 * The Coach panel, rendered, read as a learner reads it.
 * A percentage-point value once reached `formatPercent` and printed "3,600.0%", with both halves
 * passing their own tests. So this reads every percentage out of the markup, and none may be above
 * 100 or below 0. Fixtures are hand-derived literals, because figures from `@prl/poker-math` would
 * only prove the two agree.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CoachReport } from '@prl/contracts';
import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SizingContext } from '../src/bet-sizing.ts';
import { tipSubjectOf } from '../src/tip-state.ts';
import { SPLIT_POTS, UI_LABELS, UI_TIPS } from '../src/tips.ts';
import { findAll, hasClass, type MarkupElement, markupTree } from './support/markup-tree.ts';
import { loadComponent } from './support/render-component.ts';

async function render(
  report: CoachReport,
  options: { title?: string; uncounted?: string; sizing?: SizingContext } = {},
): Promise<string> {
  const CoachPanel = await loadComponent<{ report: CoachReport } & typeof options>(
    'components/CoachPanel',
    'CoachPanel',
  );
  return renderToStaticMarkup(createElement(CoachPanel, { report, ...options }));
}

test('renders the given title as the whole heading', async () => {
  const html = await render(NINE_OUT_DRAW, { title: 'The analysis in full' });
  assert.match(html, /<h2 class="prl-coach__title">The analysis in full<\/h2>/u);
});

/** Every percentage in the rendered output, attributes included, because an `aria-label` is read aloud. */
function percentagesIn(markup: string): readonly { readonly text: string; readonly value: number }[] {
  const found: { text: string; value: number }[] = [];
  for (const match of markup.matchAll(/(-?\d[\d,]*(?:\.\d+)?)\s*%/g)) {
    const text = match[1] ?? '';
    found.push({ text: `${text}%`, value: Number(text.replace(/,/g, '')) });
  }
  return found;
}

/** Every percentage that cannot be a probability. Both ends, because a unit error can carry a sign. */
function impossiblePercentagesIn(markup: string): readonly string[] {
  return percentagesIn(markup)
    .filter((entry) => entry.value > 100 || entry.value < 0)
    .map((entry) => entry.text);
}

/**
 * Hero Th 9h on Kh 7h 2c against Ks Qd, facing 50 into 100, with nine clean hearts.
 * The rule of 2 and 4 gives 9 x 4 = 36 points, carried as 0.36. The exact two-card chance is
 * 1 - (38/47) x (37/46) = 34.967622571693%, so the shortcut overstates by 1.032377428307 points.
 */
const NINE_OUT_DRAW: CoachReport = {
  street: 'flop',
  potTotal: 100,
  toCall: 50,
  outs: {
    standing: 'behind',
    clean: 9,
    dirty: 0,
    total: 9,
    cleanCards: ['3h', '4h', '5h', '6h', '8h', 'Th', 'Jh', 'Ah', 'Qh'],
    dirtyCards: [],
    explanation: 'Nine hearts complete the flush and none of them helps the opponent.',
  },
  equity: {
    heroEquity: 0.3949,
    method: 'exact-enumeration',
    trials: 990,
    confidenceHalfWidthPoints: null,
    ruleOfThumb: {
      estimate: 0.36,
      errorPoints: 1.032377428307,
      note: '9 outs with two cards to come, times 4, is roughly 36% — the rule of 2 and 4.',
    },
    perPlayer: [
      { label: 'you', equity: 0.3949, win: 0.3949, tie: 0 },
      { label: 'top pair', equity: 0.6051, win: 0.6051, tie: 0 },
    ],
  },
  potOdds: {
    pot: 100,
    toCall: 50,
    breakEvenEquity: 1 / 3,
    oddsRatio: 2,
    equitySurplus: 0.3949 - 1 / 3,
    explanation: 'Risking 50 to win 100 is 2 to 1, so the call breaks even at 33.3%.',
  },
  candidates: [
    { action: 'fold', cost: 0, ev: 0, derivation: 'EV(fold) = 0 chips.' },
    {
      action: 'call',
      to: 50,
      cost: 50,
      ev: 9.235,
      derivation: 'EV(call) = equity x (pot + call) - call.',
      potShareIfCalled: 0.3949,
    },
    {
      action: 'raise',
      to: 200,
      cost: 200,
      ev: 12.5,
      derivation: 'EV(raise) charges the call inside it.',
      foldEquityAssumed: 0.35,
      potShareIfCalled: 0.3949,
    },
  ],
  suggestion: {
    action: 'call',
    sizeRange: { min: 50, max: 50 },
    confidence: 'moderate',
    plain: 'Call. It costs 50 units and you win often enough to pay for it.',
    reason: 'Calling is ahead by 9.2 units over folding.',
    whatWouldChangeIt: ['A narrower, stronger range does the opposite.'],
  },
  stackContext: {
    effectiveStack: 400,
    spr: 4,
    potOddsOfferedByPotSizedBet: 1 / 3,
    explanation: 'The effective stack is 400 against a pot of 100.',
  },
  assumptions: ['Every hand in the opponent range is weighted equally.'],
  uncertainty: {
    method: 'exact-enumeration',
    summary: 'Computed exactly by enumerating every remaining board. There is no sampling error.',
    confidenceInterval: null,
    limitations: ['No implied odds, reverse implied odds or future-street play are modelled.'],
  },
  teachingNotes: ['The rule of 2 and 4 gives 36% on your 9 cards of clean outs.'],
};

/** A free continuation, no shortcut published, and a sampled figure with its interval. */
const CHECKED_TO: CoachReport = {
  ...NINE_OUT_DRAW,
  toCall: 0,
  outs: null,
  equity: {
    ...NINE_OUT_DRAW.equity,
    heroEquity: 0.9871,
    method: 'monte-carlo',
    trials: 40_000,
    confidenceHalfWidthPoints: 0.35,
    ruleOfThumb: null,
    perPlayer: [
      { label: 'you', equity: 0.9871, win: 0.9871, tie: 0 },
      { label: 'the opponent', equity: 0.0129, win: 0.0129, tie: 0 },
    ],
  },
  potOdds: {
    pot: 100,
    toCall: 0,
    breakEvenEquity: 0,
    oddsRatio: null,
    equitySurplus: 0.9871,
    explanation: 'Checking is free. There is nothing to call, so there is no price.',
  },
  candidates: [
    { action: 'check', cost: 0, ev: 98.71, derivation: 'EV(check) = equity x pot.' },
    { action: 'fold', cost: 0, ev: 0, derivation: 'EV(fold) = 0 chips.' },
  ],
  suggestion: {
    action: 'check',
    confidence: 'reasonable',
    plain: 'Check. It is free, and a bet is not worth more here.',
    reason: 'Checking is ahead by 0.4 units over betting 50.',
    whatWouldChangeIt: ['Nothing about the range can make folding better than a free check.'],
  },
  uncertainty: {
    method: 'monte-carlo',
    summary: 'Estimated by sampling 40,000 run-outs.',
    confidenceInterval: { level: 0.95, halfWidthPoints: 0.35 },
    limitations: ['Equity was estimated from sampled run-outs, not enumerated exhaustively.'],
  },
  teachingNotes: ['No rule-of-2-and-4 figure here: there is nothing to draw to.'],
};

/** `estimate: 36` is the rule of 2 and 4 in percentage points, on a field the panel reads as a fraction. */
const WRONG_UNIT: CoachReport = {
  ...NINE_OUT_DRAW,
  equity: {
    ...NINE_OUT_DRAW.equity,
    ruleOfThumb: { estimate: 36, errorPoints: 1.032377428307, note: 'the old percentage-point unit' },
  },
};

/** `estimate: 1.6`, found in a shipped fixture. "160.0%" is close enough to real to be believed. */
const STALE_FIXTURE: CoachReport = {
  ...NINE_OUT_DRAW,
  equity: {
    ...NINE_OUT_DRAW.equity,
    ruleOfThumb: { estimate: 1.6, errorPoints: 1.032377428307, note: 'a stale fixture value' },
  },
};

/**
 * Hero already in front (two pair, 88.2% on the flop), so all 47 unseen cards clear the outs bar.
 * The `explanation` is deliberately the old prose ("47 outs in total"), because a report can reach
 * the panel from a stale cache or file. The panel must refuse on `standing`, not on the prose.
 */
const ALREADY_AHEAD: CoachReport = {
  ...NINE_OUT_DRAW,
  outs: {
    standing: 'ahead',
    clean: 10,
    dirty: 37,
    total: 47,
    cleanCards: ['2d', '2h', '2s', '5c', '5h', 'Ad', 'As', '3c', '3d', '3h'],
    dirtyCards: ['4c', '4d', '4h', '4s', '6c', '6d', '6h', '6s', '7c', '7d'],
    explanation:
      'On Ah 5s 2c you hold Ac 5d — two pair, aces and fives — for 88% equity against a wide range. ' +
      'Of the 47 cards that can come next, 10 are clean and 37 are dirty, which is 47 outs in total.',
  },
  equity: {
    ...NINE_OUT_DRAW.equity,
    heroEquity: 0.882,
    // The Coach withholds the rule of 2 and 4 on a made hand.
    ruleOfThumb: null,
    perPlayer: [
      { label: 'you', equity: 0.882, win: 0.882, tie: 0 },
      { label: 'a wide range', equity: 0.118, win: 0.118, tie: 0 },
    ],
  },
  potOdds: { ...NINE_OUT_DRAW.potOdds, equitySurplus: 0.882 - 1 / 3 },
};

/**
 * Every figure the panel renders as a percentage, out of range at once, each in the way its type allows.
 * Prose fields stay clean, because free text is rendered verbatim and cannot be range-checked
 * (`CoachPanel` rule 5).
 */
const EVERY_FIGURE_IMPOSSIBLE: CoachReport = {
  ...NINE_OUT_DRAW,
  equity: {
    heroEquity: 1.6,
    method: 'monte-carlo',
    trials: 40_000,
    confidenceHalfWidthPoints: 5000,
    ruleOfThumb: { estimate: 1.6, errorPoints: 1.032377428307, note: 'a stale fixture value' },
    perPlayer: [
      { label: 'you', equity: 1.6, win: 1.6, tie: 0 },
      { label: 'top pair', equity: Number.NaN, win: 0, tie: 0 },
    ],
  },
  potOdds: {
    pot: 100,
    toCall: 50,
    breakEvenEquity: 2.4,
    oddsRatio: 2,
    equitySurplus: -3.2,
    explanation: 'Risking 50 to win 100 is 2 to 1.',
  },
  candidates: [
    { action: 'fold', cost: 0, ev: 0, derivation: 'EV(fold) = 0 chips.' },
    {
      action: 'call',
      to: 50,
      cost: 50,
      ev: 9.235,
      derivation: 'EV(call) = equity x (pot + call) - call.',
      foldEquityAssumed: 3,
      potShareIfCalled: 9,
    },
  ],
  stackContext: {
    effectiveStack: 400,
    spr: 4,
    potOddsOfferedByPotSizedBet: 4,
    explanation: 'The effective stack is 400 against a pot of 100.',
  },
  uncertainty: {
    method: 'monte-carlo',
    summary: 'Estimated by sampling 40,000 run-outs.',
    confidenceInterval: { level: 1.6, halfWidthPoints: 5000 },
    limitations: ['Equity was estimated from sampled run-outs, not enumerated exhaustively.'],
  },
  teachingNotes: ['A fixture built to be impossible.'],
};

test('the percentage scan has teeth', () => {
  // Calibrated against markup, because the panel can no longer produce the defect.
  const impossible = impossiblePercentagesIn(
    '<p>the rule of 2 and 4 estimates 3,600.0%</p><span aria-label="160.0%"></span><i>-50.0%</i>',
  );
  assert.deepEqual(impossible, ['3,600.0%', '160.0%', '-50.0%']);

  assert.deepEqual(impossiblePercentagesIn('<p>0.0% to 100.0%, and 41.2%</p>'), []);
});

test('no percentage the panel renders is above 100% or below 0%', async () => {
  for (const [label, report] of [
    ['a nine-out draw facing a bet', NINE_OUT_DRAW],
    ['a free continuation with a sampled figure', CHECKED_TO],
  ] as const) {
    const markup = await render(report);
    const percentages = percentagesIn(markup);
    assert.ok(percentages.length >= 5, `${label}: found only ${percentages.length} percentages to check`);

    const impossible = impossiblePercentagesIn(markup);
    assert.deepEqual(
      impossible,
      [],
      `${label}: the panel rendered ${impossible.length} percentage(s) that cannot be probabilities`,
    );
  }
});

test('the panel refuses the percentage-point unit error rather than rendering it', async () => {
  const markup = await render(WRONG_UNIT);

  assert.deepEqual(impossiblePercentagesIn(markup), [], 'no impossible percentage may reach the page');
  assert.ok(!markup.includes('3,600'), 'the percentage-point unit must never reach the page');
  assert.ok(
    markup.includes('The rule-of-thumb comparison is being withheld for this spot'),
    'and the panel has to say that it withheld the figure, not leave a silent gap',
  );
});

test('a hand already in front is not given an outs count', async () => {
  // Rule 6. The report says 47, and the panel must not put 47 next to the word "outs" anywhere.
  const markup = await render(ALREADY_AHEAD);

  assert.ok(
    !markup.includes('Outs — 47 cards in total'),
    'the section title must not publish every unseen card as an outs count',
  );
  assert.ok(
    !markup.includes('Outs, card by card (47 cards)'),
    'nor may the collapsed breakdown, which is the other place the two words meet a number',
  );
  assert.ok(
    markup.includes('Outs — no outs count for this spot'),
    'the section still has to be there, still labelled, and still say what is missing',
  );

  // The counts are true and stay, with the card-by-card list.
  assert.ok(markup.includes('10 cards'), 'the clean count survives the refusal');
  assert.ok(markup.includes('37 cards'), 'and so does the dirty count');
  assert.ok(
    markup.includes('Clean and dirty cards, one by one (47 cards)'),
    'the breakdown is still reachable, under a name that describes what is in it',
  );

  // The "dirty" bucket's stock sentence is false here, because a blank does not improve two pair.
  assert.ok(
    !markup.includes('These improve your hand but can still lose'),
    'a card that leaves hero in front has not necessarily improved anything',
  );
  assert.ok(
    markup.includes('After these you are the favourite but not safe'),
    'the bucket still has to say what it means, in words that are true of this spot',
  );

  assert.ok(
    markup.includes('Your hand is already ahead, so there are no outs to count.'),
    'the refusal has to carry its reason, exactly as the rule-of-thumb refusal does',
  );
});

test('a hand behind on the board keeps its outs count even as the favourite', async () => {
  // Jack high against aces with a flush and a straight draw is 56%, and still behind.
  const favourite = await render({
    ...NINE_OUT_DRAW,
    equity: {
      ...NINE_OUT_DRAW.equity,
      heroEquity: 0.5626,
      perPlayer: [
        { label: 'you', equity: 0.5626, win: 0.5596, tie: 0.006 },
        { label: 'opponent', equity: 0.4374, win: 0.4344, tie: 0.006 },
      ],
    },
  });
  assert.ok(favourite.includes('Outs — 9 cards in total'), 'the count is decided by the board, not 50%');
  assert.ok(!favourite.includes('Your hand is already ahead'), 'and nothing says it is ahead');
});

test('a hand level with the range keeps its outs count', async () => {
  const level = await render({
    ...NINE_OUT_DRAW,
    outs: { ...ALREADY_AHEAD.outs, standing: 'level' } as never,
  });
  assert.ok(level.includes('Outs — 47 cards in total'), 'only a hand ahead has no outs count');
  assert.ok(level.includes('Outs, card by card (47 cards)'));
  assert.ok(!level.includes('no outs count for this spot') && !level.includes('Your hand is already ahead'));
});

test('a report without the field says only what its own explanation says', async () => {
  // A stale report, from before the field: its explanation sums 9 outs, so no heading may deny one.
  const outs = NINE_OUT_DRAW.outs;
  assert.ok(outs !== null);
  const { standing: _unknown, ...stale } = outs;
  const explanation =
    'Of the 47 cards that can come next, 9 are clean and 0 are dirty, which is 9 outs in total.';
  const markup = await render({
    ...NINE_OUT_DRAW,
    outs: { ...stale, explanation } as unknown as CoachReport['outs'],
  });
  assert.ok(markup.includes('>Outs</h3>'), 'a plain heading, with no sum and no refusal');
  assert.ok(!markup.includes('no outs count'), 'nothing denies the count the explanation gives');
  assert.ok(!markup.includes('Outs — 9 cards in total'), 'and the panel publishes no sum of its own');
  assert.ok(markup.includes(explanation), "the report's own explanation is shown");
  assert.ok(markup.includes('Clean and dirty cards, one by one (9 cards)'));
  for (const claim of ['Your hand is already ahead', 'These win the pot', 'After these you are']) {
    assert.ok(!markup.includes(claim), `no standing is asserted: ${claim}`);
  }
});

test('on the turn the dirty bucket does not promise a card after the river', async () => {
  // The card counted on the turn is the river, so a dirty one is beaten or tied on it, not later.
  const turn = await render({ ...ALREADY_AHEAD, street: 'turn' });
  assert.ok(!turn.includes('the card still to come'), 'no card comes after the river');
  assert.ok(turn.includes('a hand in the range assumed below beats or ties you'), 'what a dirty river means');

  const flop = await render(ALREADY_AHEAD);
  assert.ok(
    flop.includes('A hand in the range assumed below can still beat or tie you by the river.'),
    'on the flop the river is still to come',
  );
  assert.ok(!flop.includes('beats or ties you'), 'and the turn sentence stays on the turn');
});

test('a real draw keeps its outs count', async () => {
  // The control. A nine-out flush draw at 39.5% is behind, so the count must stay.
  const markup = await render(NINE_OUT_DRAW);

  assert.ok(markup.includes('Outs — 9 cards in total'), 'a hand that is behind keeps its count');
  assert.ok(markup.includes('Outs, card by card (9 cards)'), 'and its breakdown keeps the word');
  assert.ok(
    !markup.includes('no outs count for this spot'),
    'the refusal must not fire on a spot that has a perfectly good count',
  );
  assert.ok(
    markup.includes('These improve your hand but can still lose'),
    'and the dirty bucket keeps the sentence that is true of a draw',
  );
});

/** A heads-up flop or turn where no single card reaches the bar, so `computeOuts` counts 0 and 0. */
function noOuts(
  street: 'flop' | 'turn',
  heroEquity: number,
  win: number,
  tie: number,
  method: CoachReport['equity']['method'] = 'exact-enumeration',
): CoachReport {
  return {
    ...NINE_OUT_DRAW,
    street,
    outs: {
      standing: 'behind',
      clean: 0,
      dirty: 0,
      total: 0,
      cleanCards: [],
      dirtyCards: [],
      explanation: 'Zero outs.',
    },
    equity: {
      ...NINE_OUT_DRAW.equity,
      heroEquity,
      method,
      ruleOfThumb: null,
      perPlayer: [
        { label: 'you', equity: heroEquity, win, tie },
        { label: 'opponent', equity: 1 - heroEquity, win: 1 - win - tie, tie },
      ],
    },
  };
}

test('a count of zero outs says which of three things it means', async () => {
  const cases: readonly (readonly [string, CoachReport, string, string])[] = [
    // 2c 2d on Ah Kh Qh Jh against Th 9h, a royal flush: nothing on the river reaches a split.
    [
      'drawing dead',
      noOuts('turn', 0, 0, 0),
      'Outs — none, you are drawing dead',
      'No card that can come wins or splits this pot for you',
    ],
    // As Ks on Qc 7c 2h against Ac Kc: a tie unless the opponent's fifth club comes, (36/45)(35/44) = 63.6%.
    [
      'split at best',
      noOuts('flop', 0.3182, 0, 0.6364),
      'Outs — none, a split is the best you can make',
      'The most you can win is a share of a split pot.',
    ],
    // 7d 5d on 4d 9h 2s against QQ+ and AK, measured at 18.5%: a 7 or a 5 beats AK, but not the range.
    [
      'behind with equity',
      noOuts('flop', 0.1845, 0.1845, 0),
      'Outs — none, no single card puts you ahead',
      'An out has to bring you to more than an even share of this pot on its own',
    ],
    // A sampled zero can have missed a rare runout, so it is not called dead.
    [
      'sampled zero',
      noOuts('turn', 0, 0, 0, 'monte-carlo'),
      'Outs — none, no single card puts you ahead',
      'An out has to bring you to more than an even share of this pot on its own',
    ],
  ];
  for (const [name, report, heading, lead] of cases) {
    const markup = await render(report);
    assert.ok(!markup.includes('Outs — 0 cards in total'), `${name}: zero is not a count of outs`);
    assert.ok(markup.includes(heading), `${name}: the heading reads "${heading}"`);
    assert.ok(markup.includes(lead), `${name}: the lead reads "${lead}"`);
  }
});

test('the panel refuses the stale fixture value the audit found', async () => {
  const markup = await render(STALE_FIXTURE);

  assert.deepEqual(impossiblePercentagesIn(markup), [], 'no impossible percentage may reach the page');
  assert.ok(!markup.includes('160.0'), 'the impossible figure must not survive anywhere in the markup');
  assert.ok(
    !markup.includes('The rule of 2 and 4 estimates'),
    'the claim itself must be withdrawn, not merely reworded around a bad number',
  );
  assert.ok(
    markup.includes('it is not a probability'),
    'and the reason has to be stated in the panel, in the same voice as everything else',
  );
});

test('no figure the panel renders as a percentage can be impossible, whatever it is fed', async () => {
  const markup = await render(EVERY_FIGURE_IMPOSSIBLE);

  const impossible = impossiblePercentagesIn(markup);
  assert.deepEqual(
    impossible,
    [],
    `every percentage-bearing field was out of range and the panel rendered ${impossible.length} of them: ${JSON.stringify(impossible)}`,
  );

  // Withheld sections stay labelled, because an absent tile reads as a figure the app never computes.
  for (const label of [UI_LABELS.heroShare, UI_LABELS.breakEven]) {
    assert.ok(markup.includes(label), `the "${label}" figure should still be labelled`);
  }
  assert.equal(
    markup.split('not a probability').length - 1,
    // 2 stat tiles, 2 `EquityBar` rows, 1 `EquityBar` detail (the 0 tie rate is real),
    // 2 EV-table assumptions and the rule-of-2-and-4 refusal.
    8,
    'every refused figure should say so, and the count is fixed so a lost refusal is visible',
  );

  assert.ok(markup.includes('Every hand in the opponent range is weighted equally.'), 'assumptions survive');
  assert.ok(markup.includes('How certain is this?'), 'the uncertainty note survives');
  assert.ok(
    markup.includes('its confidence level or its width is not a possible one'),
    'and the refused interval explains itself rather than claiming there was no sampling error',
  );
  assert.ok(!markup.includes('Margin of error: none'), 'a refused interval never reads as exact');
});

test('the rule-of-2-and-4 figure for a real draw renders as 36.0%', async () => {
  const markup = await render(NINE_OUT_DRAW);

  assert.ok(markup.includes('The rule of 2 and 4 estimates 36.0%'), 'the shortcut is stated as 36.0%');
  assert.ok(!markup.includes('3,600'), 'the percentage-point unit must never reach the page');
  assert.ok(!markup.includes('0.4%'), 'nor the fraction rendered as though it were already a percentage');

  // The error is in points, so it is not multiplied. `formatPoints` pluralises from the rounded figure.
  assert.ok(markup.includes('off by 1.0 point'), 'the error is a difference in points, not a percentage');
  assert.ok(!markup.includes('103.2'), 'the error must not be multiplied by 100 either');
});

test('a withheld shortcut is explained rather than silently dropped', async () => {
  // The Coach refuses the shortcut on a made hand, a draw with no clean outs, or a multiple over 100.
  const markup = await render(CHECKED_TO);
  assert.ok(
    markup.includes('No rule-of-thumb comparison for this spot'),
    'the panel should say the shortcut was withheld',
  );
  assert.ok(markup.includes('clean outs'), 'and say what the shortcut needs in order to apply');
});

test('the panel opens with the plain line, its confidence and its disclaimer, and the figures follow', async () => {
  const markup = await render(NINE_OUT_DRAW);
  const at = (text: string): number => {
    const index = markup.indexOf(text);
    assert.ok(index !== -1, `"${text}" is rendered`);
    assert.equal(markup.indexOf(text, index + 1), -1, `"${text}" is rendered once`);
    return index;
  };
  const order = [
    'One reading of this spot',
    'class="prl-suggestion__action"',
    '>moderate confidence<',
    NINE_OUT_DRAW.suggestion.plain,
    'not a claim about the best play',
    '>What this choice is worth<',
    NINE_OUT_DRAW.suggestion.reason,
    'What would change this (1 factor)',
    '<h3 class="prl-coach__section-heading">Equity</h3>',
    '>The price<',
    'Outs — 9 cards in total',
    '>Stack context<',
    '>What each choice is worth (3 choices)<',
  ];
  assert.deepEqual(
    order.toSorted((left, right) => at(left) - at(right)),
    order,
  );
});

test('a reading that leaves something out says so before it says what to do', async () => {
  const said = 'The scenario folds because of what a finishing place is worth, which this does not count.';
  const markup = await render(NINE_OUT_DRAW, { uncounted: 'what a finishing place is worth' });
  assert.ok(markup.includes('>Counting chips only</span>'));
  assert.doesNotMatch(markup, /One reading of this spot/u);
  assert.match(markup, /moderate confidence, in chips</u);
  assert.ok(markup.indexOf(said) > 0, 'the limit is on the page');
  assert.ok(markup.indexOf(said) < markup.indexOf(NINE_OUT_DRAW.suggestion.plain ?? ''), 'and comes first');

  const without = await render(NINE_OUT_DRAW);
  assert.match(without, /One reading of this spot/u, 'control: every other spot keeps its label');
  assert.doesNotMatch(without, /Counting chips only|does not count|, in chips/u);
});

test('a report from before the plain line shows its reason alone, and no empty line', async () => {
  const { plain: _dropped, ...older } = NINE_OUT_DRAW.suggestion;
  // An older API sends no field, which the type cannot say.
  const markup = await render({ ...NINE_OUT_DRAW, suggestion: older as CoachReport['suggestion'] });
  assert.doesNotMatch(markup, /prl-suggestion__plain|undefined/u);
  assert.ok(markup.includes(older.reason));
  assert.match(await render(NINE_OUT_DRAW), /prl-suggestion__plain/u, 'control: a current report has it');
});

test('explanatory prose under outs and stack is behind a disclosure, and the figures are not', async () => {
  const markup = await render(NINE_OUT_DRAW);
  const inDisclosure = (text: string): boolean => {
    const at = markup.indexOf(text);
    if (at === -1) return false;
    const open = markup.lastIndexOf('<details', at);
    return open !== -1 && markup.lastIndexOf('</details>', at) < open;
  };

  assert.ok(inDisclosure('Nine hearts complete the flush'), 'the outs prose is collapsible');
  assert.ok(inDisclosure('The effective stack is 400 against a pot of 100.'), 'and so is the stack prose');

  assert.ok(!inDisclosure('Outs — 9 cards in total'), 'the outs count stays visible');
  assert.ok(!inDisclosure('Effective stack'), 'the stack figure stays visible');
  assert.ok(!inDisclosure('Risking 50 to win 100'), 'the price explanation stays visible');
  assert.ok(!inDisclosure('One reading of this spot'), 'and so does the suggestion');
});

test('a size range reads as totals the Coach priced, and equal ends print one size', async () => {
  const suggesting = async (suggestion: Partial<CoachReport['suggestion']>) => {
    const markup = await render({
      ...NINE_OUT_DRAW,
      suggestion: { ...NINE_OUT_DRAW.suggestion, ...suggestion },
    });
    return { markup, action: /class="prl-suggestion__action">([^<]*)</u.exec(markup)?.[1] };
  };
  const spread = await suggesting({ action: 'raise', sizeRange: { min: 120, max: 380 } });
  assert.equal(spread.action, 'Raise to 120–380 units');
  assert.ok(
    spread.markup.includes(
      'Raising to 200 is worth the most of the sizes from 120 to 380 units, and each other size is within one big blind of it.',
    ),
    'a span says what its ends mean',
  );
  const single = await suggesting({ action: 'bet', sizeRange: { min: 400, max: 400 } });
  assert.equal(single.action, 'Bet to 400 units');
  const call = await suggesting({ action: 'call', sizeRange: { min: 50, max: 50 } });
  assert.equal(call.action, 'Call — 50 units');
  for (const { markup } of [single, call])
    assert.doesNotMatch(markup, /of the sizes from/u, 'one size has no span');
});

test('under a size range, the EV is the size the reading names, not the smallest (REGRESSION)', async () => {
  // eq-second-pair-vs-wide-range: every size is within a big blind of the best, 380 at 92.29.
  const raise = (to: number, ev: number) => ({ action: 'raise' as const, to, cost: to, ev, derivation: '.' });
  const markup = await render({
    ...NINE_OUT_DRAW,
    toCall: 60,
    candidates: [
      { action: 'fold', cost: 0, ev: 0, derivation: '.' },
      { action: 'call', to: 60, cost: 60, ev: 51.49, derivation: '.' },
      ...[raise(120, 90), raise(133, 90.11), raise(170, 90.44), raise(207, 90.76)],
      ...[raise(280, 91.41), raise(380, 92.29)],
    ],
    suggestion: { ...NINE_OUT_DRAW.suggestion, action: 'raise', sizeRange: { min: 120, max: 380 } },
  });
  assert.ok(
    markup.includes('+92.3 units compared with folding, and 380 units to take it.'),
    'the published EV is the highest in the span',
  );
  assert.ok(
    markup.includes(
      'Raising to 380 is worth the most of the sizes from 120 to 380 units, and each other size is within one big blind of it.',
    ),
    'the sentence names the size the EV belongs to',
  );
});

test('a starting guide reading is labelled as one and shows no units as its worth', async () => {
  const raise = (to: number, ev: number) => ({ action: 'raise' as const, to, cost: to, ev, derivation: '.' });
  const spot: CoachReport = {
    ...NINE_OUT_DRAW,
    street: 'preflop',
    outs: null,
    candidates: [{ action: 'fold', cost: 0, ev: 0, derivation: '.' }, raise(23, -4.2), raise(35, -9.7)],
    suggestion: {
      action: 'raise',
      sizeRange: { min: 23, max: 35 },
      confidence: 'low',
      basis: 'starting-guide',
      plain: 'Starting guide: raise. Your hand is in the top 2% of starting hands.',
      reason: 'This is a rule of thumb, not a calculation.',
      whatWouldChangeIt: ['Fewer players still in means the guide plays more hands.'],
    },
  };
  const block = (markup: string): string => {
    const start = markup.indexOf('class="prl-suggestion"');
    const end = markup.indexOf('>Equity</h3>');
    assert.ok(start !== -1 && end > start);
    return markup.slice(start, end);
  };
  const markup = await render(spot);
  const guide = block(markup);
  assert.match(guide, />Starting guide<\/span>/u);
  assert.match(guide, /class="prl-suggestion__action">Raise to 23–35 units</u);
  assert.match(guide, /data-confidence="low">low confidence</u);
  assert.match(guide, /What this choice is worth/u);
  assert.match(guide, />No units figure</u);
  assert.ok(
    guide.includes(
      'The figures under &quot;What each choice is worth&quot; assume nobody bets again and each opponent ' +
        'holds a top 40% hand. That is too rough here.',
    ),
  );
  assert.doesNotMatch(guide, /One reading of this spot|4\.2|9\.7|compared with folding|worth the most/u);
  assert.ok(markup.includes('not a claim about the best play'), 'the standing line stays');
  assert.match(markup, /What each choice is worth \(3 choices\)/u, 'and so does the units table');
  assert.doesNotMatch(markup, /(?:over|under|at) break-even/u, 'the share is not set against the price');

  const { basis: _dropped, ...older } = spot.suggestion;
  const olderMarkup = await render({ ...spot, suggestion: older });
  assert.match(olderMarkup, /(?:over|under|at) break-even/u);
  const units = block(olderMarkup);
  assert.match(units, /One reading of this spot/u, 'a report with no basis is a units reading');
  assert.match(units, /compared with folding/u);
  assert.doesNotMatch(units, /No units figure|>Starting guide</u);
});

test('the reading names the size button that gives its amount, and only where one does', async () => {
  // Pot 80 and nothing owed: the bar offers ⅓ pot 27, ½ pot 40, ⅔ pot 53, Pot 80 and All in 119.
  const sizing: SizingContext = { bounds: { min: 10, max: 119 }, pot: 80, toCall: 0, committedThisStreet: 0 };
  const said = async (suggestion: Partial<CoachReport['suggestion']>, context?: SizingContext) => {
    const report = { ...NINE_OUT_DRAW, suggestion: { ...NINE_OUT_DRAW.suggestion, ...suggestion } };
    const markup = await render(report, context === undefined ? {} : { sizing: context });
    return /The [^<]* button sets this size\.|Size buttons? that fits?: [^<]*\./u.exec(markup)?.[0] ?? null;
  };
  const bet = (min: number, max: number) => ({ action: 'bet' as const, sizeRange: { min, max } });
  assert.equal(await said(bet(80, 80), sizing), 'The Pot button sets this size.');
  assert.equal(await said(bet(119, 119), sizing), 'The All in button sets this size.');
  assert.equal(await said(bet(38, 45), sizing), 'Size button that fits: ½ pot.');
  assert.equal(await said(bet(40, 80), sizing), 'Size buttons that fit: ½ pot, ⅔ pot, Pot.');
  assert.equal(await said(bet(10, 10), sizing), null, 'no button gives the minimum');
  assert.equal(await said(bet(41, 52), sizing), null, 'no button falls between these');
  assert.equal(await said(bet(80, 80)), null, 'no bar on the page');
  assert.equal(await said({ action: 'call', sizeRange: { min: 80, max: 80 } }, sizing), null, 'a call');
  // A short stack: every pot size is the whole stack, and the bar keeps one button for it.
  const short = { ...sizing, bounds: { min: 10, max: 20 } };
  assert.equal(await said(bet(20, 20), short), 'The All in button sets this size.');
});

test('a Fold reading is not compared with folding (REGRESSION)', async () => {
  // Live at 1440: "0.0 units compared with folding, and 0 units to take it." under a Fold reading.
  const fold = await render({
    ...NINE_OUT_DRAW,
    suggestion: { ...NINE_OUT_DRAW.suggestion, action: 'fold' },
  });
  assert.doesNotMatch(fold, /compared with folding/u);
  assert.match(fold, /What this choice is worth/u, 'the figure itself stays');
  const call = await render({
    ...NINE_OUT_DRAW,
    suggestion: { ...NINE_OUT_DRAW.suggestion, action: 'call' },
  });
  assert.match(call, /compared with folding/u, 'every other reading keeps its comparison');
});

test('a call reads what its Call button costs, not the street total it reaches (REGRESSION)', async () => {
  // rk-nine-big-blinds-call-or-fold: the 800 blind is in, so calling 6,400 makes the street 7,200.
  const markup = await render({
    ...NINE_OUT_DRAW,
    toCall: 6_400,
    candidates: [
      { action: 'fold', cost: 0, ev: 0, derivation: 'EV(fold) = 0 chips.' },
      { action: 'call', to: 7_200, cost: 6_400, ev: 1_235.24, derivation: 'EV(call) charges the call.' },
    ],
    suggestion: { ...NINE_OUT_DRAW.suggestion, action: 'call', sizeRange: { min: 7_200, max: 7_200 } },
  });
  assert.equal(/class="prl-suggestion__action">([^<]*)</u.exec(markup)?.[1], 'Call — 6,400 units');
  const rows = [...markup.matchAll(/class="prl-candidates__action" scope="row">([^<]*)</gu)];
  assert.deepEqual(
    rows.map((row) => row[1]),
    ['Fold', 'Call'],
  );
  assert.doesNotMatch(markup, /7,200/u, 'the street total is not a figure the table shows');
});

test('a reading that is all in says so, as its button does (REGRESSION)', async () => {
  // rk-nine-big-blinds-call-or-fold: 6,400 is the whole stack behind, and the button reads "Call all in".
  const reading = async (suggestion: Partial<CoachReport['suggestion']>) => {
    const markup = await render({
      ...NINE_OUT_DRAW,
      toCall: 6_400,
      candidates: [
        { action: 'fold', cost: 0, ev: 0, derivation: '.' },
        { action: 'call', to: 7_200, cost: 6_400, ev: 1_235.24, derivation: '.', allIn: true },
        { action: 'raise', to: 1_000, cost: 1_000, ev: 9, derivation: '.', allIn: true },
      ],
      suggestion: { ...NINE_OUT_DRAW.suggestion, ...suggestion },
    });
    const rows = [...markup.matchAll(/class="prl-candidates__action" scope="row">([^<]*)</gu)];
    return {
      action: /class="prl-suggestion__action">([^<]*)</u.exec(markup)?.[1],
      rows: rows.map((row) => row[1]),
    };
  };
  const call = await reading({ action: 'call', sizeRange: { min: 7_200, max: 7_200 } });
  assert.equal(call.action, 'Call all in — 6,400 units');
  assert.deepEqual(call.rows, ['Fold', 'Call all in', 'Raise to 1,000 units, all in']);
  const raise = await reading({ action: 'raise', sizeRange: { min: 1_000, max: 1_000 } });
  assert.equal(raise.action, 'Raise to 1,000 units, all in');
});

test('a negative margin over break-even is said to be under it (REGRESSION)', async () => {
  // The Lab once printed "▼ −27.0 points over the break-even equity".
  const label = (markup: string): string | undefined =>
    /class="prl-metric__delta-label">([^<]*)</u.exec(markup)?.[1];
  const priced = (surplus: number): CoachReport => ({
    ...NINE_OUT_DRAW,
    potOdds: { ...NINE_OUT_DRAW.potOdds, equitySurplus: surplus },
  });
  assert.equal(label(await render(priced(-0.27))), 'under break-even');
  assert.equal(label(await render(priced(0.0616))), 'over break-even');
  // Rounds to 0.0 points, which the metric renders flat: neither over nor under.
  assert.equal(label(await render(priced(-0.0004))), 'at break-even');
});

/** The equity and price sections' text, tags stripped, as a learner reads the two tiles. */
async function tilesOf(report: CoachReport): Promise<{ equity: string; price: string }> {
  const tree = markupTree(await render(report));
  const text = (className: string): string => {
    const [section] = findAll(tree, (element) => hasClass(element, className));
    assert.ok(section !== undefined, `${className} renders`);
    return section.inner.replace(/<[^>]*>/gu, ' ').replace(/\s+/gu, ' ');
  };
  return { equity: text('prl-coach__section--equity'), price: text('prl-coach__section--price') };
}

/** An opponent all in for less: the share and margin the report carries price no single pot. */
const SPLIT: CoachReport = {
  ...NINE_OUT_DRAW,
  potOdds: {
    ...NINE_OUT_DRAW.potOdds,
    splitAcrossPots: true,
    summary:
      'Calling costs 50. An opponent all in for less splits the middle into separate pots, so no single ' +
      'share prices this call. The call row prices each pot.',
  },
};

test('separate pots show no single share and no margin over it', async () => {
  const { equity, price } = await tilesOf(SPLIT);
  assert.ok(price.includes(SPLIT_POTS.breakEven), price);
  assert.doesNotMatch(price, /33\.3/u, 'the break-even share is not printed');
  assert.ok(equity.includes(SPLIT_POTS.equity), equity);
  assert.doesNotMatch(equity, /break-even|points/u, 'no margin over break-even');
});

test('a single pot, and an older report without the field, keep the share and the margin', async () => {
  assert.equal('splitAcrossPots' in NINE_OUT_DRAW.potOdds, false, 'the fixture is an older report');
  for (const report of [NINE_OUT_DRAW, { ...NINE_OUT_DRAW, potOdds: { ...NINE_OUT_DRAW.potOdds } }]) {
    const { equity, price } = await tilesOf(report);
    assert.match(price, /33\.3/u);
    assert.ok(!price.includes(SPLIT_POTS.breakEven));
    assert.match(equity, /6\.2 points over break-even/u);
    assert.ok(!equity.includes(SPLIT_POTS.equity));
  }
});

/** The Outs section's text, tags stripped, so a reason is read as the learner reads it. */
function outsSectionText(markup: string): string {
  const start = markup.indexOf('>Outs</h3>');
  assert.notEqual(start, -1, 'the Outs section is rendered');
  return markup
    .slice(start, markup.indexOf('</section>', start))
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');
}

test('a spot with no outs count names its own reason, not another street’s', async () => {
  const withheld = (street: string, opponents: number): CoachReport => ({
    ...CHECKED_TO,
    street,
    equity: {
      ...CHECKED_TO.equity,
      perPlayer: Array.from({ length: opponents + 1 }, (_, seat) => ({
        label: seat === 0 ? 'you' : `opponent ${seat}`,
        equity: 1 / (opponents + 1),
        win: 1 / (opponents + 1),
        tie: 0,
      })),
    },
  });
  const reasons = {
    multiway: 'counted against a single opponent',
    river: 'The board is complete',
    preflop: 'no board has been dealt yet',
  };
  const cases = [
    { spot: withheld('flop', 2), expected: reasons.multiway },
    { spot: withheld('turn', 4), expected: reasons.multiway },
    { spot: withheld('river', 1), expected: reasons.river },
    { spot: withheld('river', 3), expected: reasons.river },
    { spot: withheld('preflop', 1), expected: reasons.preflop },
  ];
  for (const { spot, expected } of cases) {
    const text = outsSectionText(await render(spot));
    const label = `${spot.street} against ${spot.equity.perPlayer.length - 1}`;
    assert.ok(text.includes(expected), `${label}: says "${expected}", got "${text}"`);
    for (const other of Object.values(reasons).filter((reason) => reason !== expected)) {
      assert.ok(!text.includes(other), `${label}: does not also claim "${other}"`);
    }
  }
  assert.match(outsSectionText(await render(withheld('flop', 2))), /2 opponents are still in this hand/);
});

test('an exact count names showdowns, which a complete river has without any board to come', async () => {
  const note = (markup: string) => /exact enumeration of (\d[\d,]*) (\w+)\./u.exec(markup)?.slice(1);
  assert.deepEqual(note(await render(NINE_OUT_DRAW)), ['990', 'showdowns']);
  const river: CoachReport = {
    ...NINE_OUT_DRAW,
    street: 'river',
    outs: null,
    equity: { ...NINE_OUT_DRAW.equity, trials: 417, ruleOfThumb: null },
  };
  const markup = await render(river);
  assert.deepEqual(note(markup), ['417', 'showdowns']);
  assert.doesNotMatch(markup, /enumeration of \d[\d,]* boards?/u);
});

test('the derivation and the uncertainty note count what the equity tile counts (REGRESSION)', async () => {
  const text = (markup: string) => markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const sentenceOf = (markup: string, opening: string) => {
    const start = text(markup).indexOf(opening);
    assert.notEqual(start, -1, `"${opening}" is rendered`);
    return text(markup).slice(start, text(markup).indexOf('.', start) + 1);
  };
  const river = text(
    await render({
      ...NINE_OUT_DRAW,
      street: 'river',
      outs: null,
      equity: { ...NINE_OUT_DRAW.equity, trials: 417, ruleOfThumb: null },
    }),
  );
  assert.equal(sentenceOf(river, 'Equity came from'), 'Equity came from exact enumeration of 417 showdowns.');
  // A label, as the sampled line is.
  assert.match(river, /Margin of error: none\. Every possible deal was counted\./u);
  assert.doesNotMatch(river, /Every remaining board/u, 'a complete river has no board to come');
  const sampled = await render(CHECKED_TO);
  assert.equal(
    sentenceOf(sampled, 'Equity came from'),
    'Equity came from Monte Carlo sampling of 40,000 runs.',
  );
  // The count is said once, so the equity tile does not repeat it in a note.
  assert.doesNotMatch(text(sampled), /runs sampled|showdowns enumerated/u, 'the tile does not restate it');
});

test('with no more betting, the stack section shows no SPR band', async () => {
  const stackText = (markup: string): string => {
    const start = markup.indexOf('>Stack context</h3>');
    assert.notEqual(start, -1, 'the Stack context section is rendered');
    return markup.slice(start, markup.indexOf('</section>', start)).replace(/<[^>]+>/g, ' ');
  };
  const closed = stackText(
    await render({
      ...NINE_OUT_DRAW,
      stackContext: { ...NINE_OUT_DRAW.stackContext, effectiveStack: 0, spr: 0 },
    }),
  );
  assert.doesNotMatch(closed, /committed|Price a pot-sized bet would offer|33\.3%/u);
  assert.match(closed, /No more betting/u);
  const open = stackText(await render(NINE_OUT_DRAW));
  assert.match(open, /4 — medium/u, 'control: a stack behind keeps its SPR band');
  // A pot-sized bet always lays a third, so that tile said the same on every hand and is gone.
  assert.doesNotMatch(open, /Price a pot-sized bet would offer|33\.3%/u);
  assert.doesNotMatch(open, /No more betting/u);
});

test('when the call puts in the rest of the stack, the stack section says no more betting (REGRESSION)', async () => {
  const stackText = (markup: string): string => {
    const start = markup.indexOf('>Stack context</h3>');
    assert.notEqual(start, -1, 'the Stack context section is rendered');
    return markup.slice(start, markup.indexOf('</section>', start)).replace(/<[^>]+>/g, ' ');
  };
  // Hero has 50 behind facing a bet of 50 from an opponent who covers it: SPR 0.5, opponent not all in.
  const allInCall = stackText(
    await render({
      ...NINE_OUT_DRAW,
      candidates: NINE_OUT_DRAW.candidates
        .filter((row) => row.action !== 'raise')
        .map((row) => (row.action === 'call' ? { ...row, allIn: true as const } : row)),
      stackContext: { ...NINE_OUT_DRAW.stackContext, effectiveStack: 50, spr: 0.5 },
    }),
  );
  assert.match(allInCall, /No more betting/u);
  assert.match(allInCall, /Calling puts in the rest of your stack/u);
  assert.doesNotMatch(allInCall, /committed|Price a pot-sized bet would offer|Every opponent is all in/u);
});

test('the chips past a short hero are a side pot only when a second opponent can contest them', async () => {
  // Hero calls 30 all in into a 310 shove: 50 to win, 270 out of reach.
  const short = (outOfReach: CoachReport['outOfReach']): CoachReport => ({
    ...NINE_OUT_DRAW,
    potTotal: 320,
    toCall: 30,
    potOdds: { ...NINE_OUT_DRAW.potOdds, pot: 50, toCall: 30, breakEvenEquity: 0.375, oddsRatio: 5 / 3 },
    ...(outOfReach === undefined ? {} : { outOfReach }),
  });
  const headsUp = await render(short('uncalled'));
  assert.match(
    headsUp,
    /270 units is the part of the bet you cannot match, which goes back to the bettor uncalled\./u,
  );
  assert.doesNotMatch(headsUp, /side pot/u);
  assert.match(await render(short('side-pot')), /270 units is a side pot you are not in\./u);
});

test('a tip opens beside what it explains, so the method tip does not cover the share it is about', async () => {
  const tree = markupTree(await render(NINE_OUT_DRAW));
  const tips = findAll(tree, (element) => hasClass(element, 'prl-tip'));
  assert.ok(tips.length >= 6, `only ${tips.length} tips rendered`);
  const subjectOf = (term: string) => {
    const tip = tips.find((candidate) => candidate.inner.includes(`About ${term}<`));
    assert.ok(tip !== undefined, `no tip about ${term}`);
    return tipSubjectOf(tip);
  };
  // The method says how the share was found, and at 390px a bubble under its own row sat on the share.
  const method = subjectOf('exact count and estimate');
  assert.ok(method.inner.includes(UI_LABELS.heroShare), 'the share is inside what the method tip avoids');
  assert.ok(method.inner.includes('prl-metric__value'), 'and so is its figure');
  // The share under the heading has its own tip, so a second on the heading said the same thing.
  const heading = findAll(tree, (element) => element.tag === 'h3' && element.inner === 'Equity')[0];
  assert.ok(heading !== undefined, 'the equity section keeps its heading');
  assert.ok(!tips.some((tip) => tip.inner.includes('About equity<')), 'the heading carries no tip');
  assert.ok(tips.some((tip) => tip.inner.includes(`About ${UI_TIPS.heroShare.term}<`)));
});

/** Inside a `<details>` that is not open, so a reader has to open it to see the element. */
function collapsed(element: MarkupElement): boolean {
  for (let node = element.parentElement; node !== null; node = node.parentElement) {
    if (node.tag === 'details') return !node.hasAttribute('open');
  }
  return false;
}

/** Five players preflop, every share and every win distinct, so a duplicated row cannot hide. */
const FIVE_WAY: CoachReport = {
  ...NINE_OUT_DRAW,
  street: 'preflop',
  outs: null,
  equity: {
    ...NINE_OUT_DRAW.equity,
    heroEquity: 0.214,
    ruleOfThumb: null,
    perPlayer: [
      { label: 'you', equity: 0.214, win: 0.203, tie: 0.022 },
      { label: 'seat 2', equity: 0.183, win: 0.172, tie: 0.011 },
      { label: 'seat 3', equity: 0.197, win: 0.186, tie: 0.012 },
      { label: 'seat 4', equity: 0.206, win: 0.195, tie: 0.013 },
      { label: 'seat 5', equity: 0.2, win: 0.189, tie: 0.014 },
    ],
  },
  potOdds: { ...NINE_OUT_DRAW.potOdds, equitySurplus: 0.214 - 1 / 3 },
};

test('multiway, hero’s share stays open and every other player is one click away, once each', async () => {
  const tree = markupTree(await render(FIVE_WAY));
  const rows = findAll(tree, (element) => hasClass(element, 'prl-equity-bar__row'));
  const shareOf = (row: MarkupElement): string =>
    findAll(row, (element) => hasClass(element, 'prl-equity-bar__value'))[0]?.inner ?? '';
  assert.deepEqual(
    rows.map(shareOf),
    ['21.4%', '18.3%', '19.7%', '20.6%', '20.0%'],
    'each player renders exactly once, in order',
  );
  assert.equal(collapsed(rows[0] as MarkupElement), false, 'hero’s row is not behind the toggle');
  assert.ok(rows.slice(1).every(collapsed), 'every other player is');

  const more = findAll(tree, (element) => hasClass(element, 'prl-equity-bar__more'));
  assert.equal(more.length, 1);
  assert.match(more[0]?.inner ?? '', /<summary class="prl-disclose__summary">Other 4 players<\/summary>/u);
  // Both lists are lists of terms, so axe `definition-list` and `dlitem` hold on each.
  assert.equal(findAll(tree, (element) => hasClass(element, 'prl-equity-bar__readout')).length, 2);
});

test('heads-up, both players stay open and there is no toggle', async () => {
  const tree = markupTree(await render(NINE_OUT_DRAW));
  const rows = findAll(tree, (element) => hasClass(element, 'prl-equity-bar__row'));
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => !collapsed(row)));
  assert.equal(findAll(tree, (element) => hasClass(element, 'prl-equity-bar__more')).length, 0);
});

test('what would change the reading is collapsed, and the reading and its caveat are not', async () => {
  const two: CoachReport = {
    ...NINE_OUT_DRAW,
    suggestion: {
      ...NINE_OUT_DRAW.suggestion,
      whatWouldChangeIt: ['A narrower, stronger range does the opposite.', 'A deeper stack would too.'],
    },
  };
  for (const [report, summary] of [
    [NINE_OUT_DRAW, 'What would change this (1 factor)'],
    [two, 'What would change this (2 factors)'],
  ] as const) {
    const tree = markupTree(await render(report));
    const suggestion = findAll(tree, (element) => hasClass(element, 'prl-suggestion'))[0];
    assert.ok(suggestion !== undefined);
    const details = findAll(suggestion, (element) => element.tag === 'details');
    assert.equal(details.length, 1);
    assert.match(details[0]?.inner ?? '', new RegExp(`>${summary.replace(/[()]/gu, '\\$&')}</summary>`, 'u'));
    for (const change of report.suggestion.whatWouldChangeIt) {
      assert.ok(details[0]?.inner.includes(change), `"${change}" is behind the toggle`);
    }
    const outside = suggestion.inner.replace(details[0]?.inner ?? '', '');
    assert.ok(outside.includes('One reading of this spot'), 'the label stays open');
    assert.ok(outside.includes(report.suggestion.plain), 'so does the plain line');
    assert.ok(outside.includes(report.suggestion.reason), 'so does the reason');
    // A substring of the caveat stays true after the rest of the sentence is deleted.
    const disclaimer =
      'A suggestion based on the assumptions below, not a claim about the best play. Different ' +
      'assumptions about your opponent give different answers.';
    assert.ok(
      outside.replace(/\s+/gu, ' ').includes(disclaimer),
      'the full disclaimer, not only the caveat clause',
    );
  }
});

test('every jump link lands on an element of its own panel, and two panels share no id', async () => {
  const CoachPanel = await loadComponent<{ readonly report: CoachReport }>(
    'components/CoachPanel',
    'CoachPanel',
  );
  // One tree, because two separate renders each restart `useId` and would agree by construction.
  const markup = renderToStaticMarkup(
    createElement(
      Fragment,
      null,
      createElement(CoachPanel, { report: NINE_OUT_DRAW }),
      createElement(CoachPanel, { report: FIVE_WAY }),
    ),
  );
  const tree = markupTree(markup);
  const ids = findAll(tree, (element) => element.hasAttribute('id')).map(
    (element) => element.attributes.get('id') ?? '',
  );
  assert.equal(new Set(ids).size, ids.length, `duplicate ids: ${ids.join(', ')}`);

  const panels = findAll(tree, (element) => hasClass(element, 'prl-coach'));
  assert.equal(panels.length, 2);
  for (const panel of panels) {
    const links = findAll(panel, (element) => hasClass(element, 'prl-coach__jump-link'));
    assert.deepEqual(
      links.map((link) => link.inner),
      ['Reading', 'Equity', 'Price', 'Depth', 'Details'],
    );
    for (const link of links) {
      const href = link.attributes.get('href') ?? '';
      assert.match(href, /^#[A-Za-z0-9_-]+$/u, `${href} is a plain fragment`);
      const target = findAll(panel, (element) => element.attributes.get('id') === href.slice(1));
      assert.equal(target.length, 1, `${href} lands inside its own panel`);
    }
  }
  // A link to the wrong panel is the failure this guards, so the two panels' targets must differ.
  const hrefs = findAll(tree, (element) => hasClass(element, 'prl-coach__jump-link')).map((link) =>
    link.attributes.get('href'),
  );
  assert.equal(new Set(hrefs).size, 10);
});

/** Text with its tags stripped, so a chip's glyph and label read as one string. */
const plain = (element: MarkupElement): string => element.inner.replace(/<[^>]+>/gu, '').trim();

test('the equity chip and the uncertainty chip name the method in the same words', async () => {
  for (const report of [NINE_OUT_DRAW, CHECKED_TO]) {
    const tree = markupTree(await render(report));
    const [equity] = findAll(tree, (element) => hasClass(element, 'prl-coach__method'));
    const [note] = findAll(tree, (element) => hasClass(element, 'prl-uncertainty__method'));
    assert.ok(equity !== undefined && note !== undefined, 'both method chips render');
    assert.equal(plain(equity), plain(note));
    // The tone too, or one method is tinted two ways in one panel.
    assert.ok(equity.attributes.has('data-tone'), 'the equity chip has a tone');
    assert.equal(equity.attributes.get('data-tone'), note.attributes.get('data-tone'));
  }
});

test('the interval sentence keeps the two decimals the figure beside the equity shows', async () => {
  const tree = markupTree(await render(CHECKED_TO));
  const [sentence] = findAll(tree, (element) => hasClass(element, 'prl-uncertainty__interval'));
  assert.ok(sentence !== undefined, 'the interval sentence renders');
  assert.equal(plain(sentence), 'Margin of error: ± 0.35 points (95% confidence).');
  // The equity Metric's own interval, not the whole panel: the sentence above already holds that text.
  const figures = findAll(tree, (element) => hasClass(element, 'prl-metric__interval'));
  assert.ok(figures.length > 0, 'the equity figure carries an interval');
  for (const figure of figures) assert.equal(plain(figure), '± 0.35 points');
});

test('the price shows its summary, and the working behind it is one click away (REGRESSION)', async () => {
  const summary =
    'Calling costs 50 to win the 100 in the pot. You break even with an average share of 33.3% of the pot after your call.';
  const html = await render({ ...NINE_OUT_DRAW, potOdds: { ...NINE_OUT_DRAW.potOdds, summary } });
  const tree = markupTree(html);
  const [price] = findAll(tree, (element) => hasClass(element, 'prl-coach__section--price'));
  assert.ok(price !== undefined, 'the price section renders');
  assert.ok(price.inner.includes(summary), 'the summary sits under the tiles');
  assert.ok(!price.inner.includes(NINE_OUT_DRAW.potOdds.explanation), 'the working is not in the open');
  const derived = findAll(tree, (element) => element.tag === 'details').find((details) =>
    details.inner.includes('How these figures are derived'),
  );
  assert.ok(derived?.inner.includes(NINE_OUT_DRAW.potOdds.explanation), 'the working is in the disclosure');
  assert.equal(html.split(NINE_OUT_DRAW.potOdds.explanation).length - 1, 1, 'and is said once');
});

test('a report from before the summary shows the working in its place, once', async () => {
  assert.equal(NINE_OUT_DRAW.potOdds.summary, undefined, 'the fixture is an older report');
  const html = await render(NINE_OUT_DRAW);
  const [price] = findAll(markupTree(html), (element) => hasClass(element, 'prl-coach__section--price'));
  assert.ok(price?.inner.includes(NINE_OUT_DRAW.potOdds.explanation), 'the working stands in for it');
  assert.equal(html.split(NINE_OUT_DRAW.potOdds.explanation).length - 1, 1, 'and is not repeated');
});

test('an empty summary is treated as none: the working shows in its place, not an empty paragraph', async () => {
  const html = await render({ ...NINE_OUT_DRAW, potOdds: { ...NINE_OUT_DRAW.potOdds, summary: '' } });
  const [price] = findAll(markupTree(html), (element) => hasClass(element, 'prl-coach__section--price'));
  assert.ok(price?.inner.includes(NINE_OUT_DRAW.potOdds.explanation), 'the working stands in for it');
  assert.doesNotMatch(price?.inner ?? '', /<p class="prl-coach__prose"><\/p>/u, 'no empty paragraph');
});

test('the Coach explains expected value, the assumed hands and the margin of error in tips', async () => {
  const html = await render(CHECKED_TO);
  for (const term of ['expected value', 'the assumed hands', 'margin of error']) {
    assert.ok(html.includes(`About ${term}<`), `no tip about ${term}`);
  }
  // The lists are shared with the Lab and Review, which ask for no tip and so gain no tab stop.
  const AssumptionList = await loadComponent<{ items: readonly string[] }>(
    'components/AssumptionList',
    'AssumptionList',
  );
  const UncertaintyNote = await loadComponent<{ note: CoachReport['uncertainty'] }>(
    'components/UncertaintyNote',
    'UncertaintyNote',
  );
  const bare = renderToStaticMarkup(
    createElement(
      Fragment,
      null,
      createElement(AssumptionList, { items: CHECKED_TO.assumptions }),
      createElement(UncertaintyNote, { note: CHECKED_TO.uncertainty }),
    ),
  );
  assert.doesNotMatch(bare, /<button/u);
});

test('a row nobody folds to says so, instead of a rate of 0%', async () => {
  const at = (foldEquityAssumed: number): CoachReport => ({
    ...NINE_OUT_DRAW,
    candidates: NINE_OUT_DRAW.candidates.map((row) =>
      row.action === 'raise' ? { ...row, foldEquityAssumed } : row,
    ),
  });
  const never = await render(at(0));
  assert.match(never, /assumes opponents never fold/u);
  assert.doesNotMatch(never, /assumes opponents fold/u);
  assert.match(await render(at(0.35)), /assumes opponents fold 35/u);
});

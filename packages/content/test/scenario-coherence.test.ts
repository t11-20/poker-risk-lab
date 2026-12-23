/**
 * Scenarios that are well-formed but describe a table that cannot exist. A shipped scenario said a
 * seat moved all in for 7,200 and still recorded 7,200 behind. The first tests pin the shipped data
 * by number. The rest reintroduce each defect to prove the validator fails on it.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectContentProblems, content, readRawContent } from '../src/index.ts';

type RawScenario = Record<string, unknown>;

const isRecord = (value: unknown): value is RawScenario =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function scenarioNamed(id: string): RawScenario {
  const found = readRawContent().scenarios.find(
    (scenario): scenario is RawScenario => isRecord(scenario) && scenario['id'] === id,
  );
  assert.ok(found !== undefined, `no scenario "${id}" in the content data`);
  return structuredClone(found);
}

/** Problems about `scenario` alone. The rest of the bundle is real so cross-references resolve. */
function problemsFor(scenario: RawScenario): readonly string[] {
  const raw = readRawContent();
  return collectContentProblems({ ...raw, scenarios: [scenario] }).filter((problem) =>
    problem.startsWith('scenarios[0]'),
  );
}

function seatsOf(scenario: RawScenario): RawScenario[] {
  const seats = scenario['seats'];
  assert.ok(Array.isArray(seats), 'expected an array of seats');
  return seats.filter(isRecord);
}

function seatLabelled(scenario: RawScenario, label: string): RawScenario {
  const seat = seatsOf(scenario).find((entry) => entry['label'] === label);
  assert.ok(seat !== undefined, `no seat labelled ${label}`);
  return seat;
}

function heroOf(scenario: RawScenario): RawScenario {
  const hero = seatsOf(scenario).find((entry) => entry['isHero'] === true);
  assert.ok(hero !== undefined, 'no hero seat');
  return hero;
}

function committedOf(scenario: RawScenario): Record<string, number> {
  const committed = scenario['committedThisStreet'];
  assert.ok(isRecord(committed), 'expected committedThisStreet');
  return committed as Record<string, number>;
}

const mentioning = (problems: readonly string[], needle: RegExp): string[] =>
  problems.filter((problem) => needle.test(problem));

test('every shipped scenario is internally coherent', () => {
  const problems = collectContentProblems(readRawContent());
  assert.deepEqual(problems, [], `content validation failed:\n  - ${problems.join('\n  - ')}`);
});

test('a seat the prose calls all in has nothing behind, in every shipped scenario', () => {
  // `stack` is chips behind, so an all-in seat holds 0.
  const offenders: string[] = [];
  for (const scenario of content().scenarios) {
    const committed = scenario.committedThisStreet ?? {};
    for (const match of scenario.facingAction.matchAll(/all[-\s]?in for ([\d,]+)/gi)) {
      const amount = Number((match[1] ?? '').replace(/,/g, ''));
      const seat = scenario.seats.find((entry) => (committed[entry.seat] ?? 0) === amount);
      if (seat === undefined) {
        offenders.push(`${scenario.id}: nobody committed the ${amount} the prose describes`);
      } else if (seat.stack !== 0) {
        offenders.push(`${scenario.id}: ${seat.label} is all in for ${amount} but has ${seat.stack} behind`);
      }
    }
  }
  assert.deepEqual(offenders, [], `all-in seats with chips behind:\n  - ${offenders.join('\n  - ')}`);
});

test('rk-nine-big-blinds-call-or-fold is nine big blinds deep, on both sides', () => {
  // Pinned by number. This is the scenario the audit found.
  const scenario = content().scenarios.find((entry) => entry.id === 'rk-nine-big-blinds-call-or-fold');
  assert.ok(scenario !== undefined);
  const committed = scenario.committedThisStreet ?? {};
  const depth = (label: string): number => {
    const seat = scenario.seats.find((entry) => entry.label === label);
    assert.ok(seat !== undefined, `no ${label}`);
    return (seat.stack + (committed[seat.seat] ?? 0)) / scenario.bigBlind;
  };

  assert.equal(depth('SB'), 9, 'the small blind shoves nine big blinds');
  assert.equal(depth('BB'), 9, 'hero is nine big blinds deep, as the title says');

  const smallBlind = scenario.seats.find((entry) => entry.label === 'SB');
  const hero = scenario.seats.find((entry) => entry.isHero === true);
  assert.equal(smallBlind?.stack, 0, 'a seat that has moved all in has nothing behind');
  assert.equal(hero?.stack, scenario.toCall, 'calling is for the rest of hero');
});

test('rk-when-survival-outweighs-chip-ev really does put hero all in, as it says', () => {
  const scenario = content().scenarios.find((entry) => entry.id === 'rk-when-survival-outweighs-chip-ev');
  assert.ok(scenario !== undefined);
  const committed = scenario.committedThisStreet ?? {};
  const hero = scenario.seats.find((entry) => entry.isHero === true);
  const smallBlind = scenario.seats.find((entry) => entry.label === 'SB');
  assert.ok(hero !== undefined && smallBlind !== undefined);

  assert.equal(smallBlind.stack, 0);
  // "moves all in for 24,000, which is exactly what hero has"
  assert.equal(hero.stack + (committed[hero.seat] ?? 0), committed[smallBlind.seat]);
  // "Calling puts hero all in"
  assert.equal(scenario.toCall, hero.stack);
});

test('an all-in seat written with chips behind is rejected', () => {
  const scenario = scenarioNamed('rk-nine-big-blinds-call-or-fold');
  // The shipped defect: the whole stack recorded as both committed and behind.
  seatLabelled(scenario, 'SB')['stack'] = 7200;

  const problems = problemsFor(scenario);
  assert.ok(
    mentioning(problems, /moved all in for 7200/).length === 1,
    `expected an all-in coherence problem, got:\n  - ${problems.join('\n  - ')}`,
  );
  assert.match(problems.join('\n'), /must be 0/);
});

test('a title that names a stack depth hero does not have is rejected', () => {
  const scenario = scenarioNamed('rk-nine-big-blinds-call-or-fold');
  heroOf(scenario)['stack'] = 10000; // 10800 total at bigBlind 800: 13.5 blinds, not nine

  const problems = problemsFor(scenario);
  assert.ok(
    mentioning(problems, /\.title:.*Nine big blinds/).length === 1,
    `expected a stated-depth problem, got:\n  - ${problems.join('\n  - ')}`,
  );
});

test('a price that does not match the chips on the table is rejected', () => {
  const scenario = scenarioNamed('rk-nine-big-blinds-call-or-fold');
  scenario['toCall'] = 6000;

  assert.match(problemsFor(scenario).join('\n'), /hero owes 6400/);
});

test('hero cannot be asked to call more than hero has behind', () => {
  const scenario = scenarioNamed('eq-flush-draw-turn-small-bet');
  heroOf(scenario)['stack'] = 10;

  assert.match(problemsFor(scenario).join('\n'), /more than hero has behind \(10\)/);
});

test('"calling puts hero all in" is checked against hero\'s remaining chips', () => {
  const scenario = scenarioNamed('rk-when-survival-outweighs-chip-ev');
  heroOf(scenario)['stack'] = 30_000;

  assert.match(problemsFor(scenario).join('\n'), /says calling puts hero all in, but hero has 30000 behind/);
});

test('a bet size or pot in the prose that the numbers contradict is rejected', () => {
  const scenario = scenarioNamed('fl-board-plays-itself-river');
  scenario['potBeforeStreet'] = 84;

  assert.match(problemsFor(scenario).join('\n'), /pot of 85, but potBeforeStreet is 84/);
});

test('a preflop scenario where the blinds are not posted is rejected', () => {
  const scenario = scenarioNamed('fl-same-cards-under-the-gun');
  committedOf(scenario)['2'] = 4; // the big blind, posting less than the big blind

  assert.match(problemsFor(scenario).join('\n'), /a seat labelled BB has posted at least 10/);
});

test('committedThisStreet cannot name a seat that is not at the table', () => {
  const scenario = scenarioNamed('fl-board-plays-itself-river');
  // 0 keeps toCall unchanged, so only one check fires.
  committedOf(scenario)['4'] = 0;

  assert.match(problemsFor(scenario).join('\n'), /seat 4 is not at this table/);
});

test('a seat with nothing behind and nothing committed is rejected', () => {
  const scenario = scenarioNamed('fl-board-plays-itself-river');
  seatLabelled(scenario, 'SB')['stack'] = 0; // folded seat, nothing in, nothing behind

  assert.match(problemsFor(scenario).join('\n'), /not in the hand/);
});

test('a big blind that is not above the small blind is rejected', () => {
  const scenario = scenarioNamed('fl-board-plays-itself-river');
  scenario['bigBlind'] = 5;

  assert.match(problemsFor(scenario).join('\n'), /not above the small blind of 5/);
});

test('a bounded depth in the prose is not read as a claim about one seat', () => {
  // "under four big blinds each" describes stacks of 2.5 and 3.5. This control must stay quiet.
  const scenario = scenarioNamed('rk-when-survival-outweighs-chip-ev');
  assert.deepEqual(problemsFor(scenario), []);
  assert.ok(
    (scenario['assumptions'] as string[]).some((text) => /under four big blinds/.test(text)),
    'this control is only meaningful while the scenario still contains the bounded phrase',
  );
});

test('a scenario that says the opponent does not fold must declare that the whole range continues', () => {
  const draw = scenarioNamed('fl-flush-draw-counting-outs');
  assert.equal(draw['wholeRangeContinues'], true);
  draw['wholeRangeContinues'] = false;
  assert.equal(mentioning(problemsFor(draw), /wholeRangeContinues.*does not fold/).length, 1);

  const range = scenarioNamed('rk-high-spr-same-top-pair');
  range['wholeRangeContinues'] = true;
  assert.equal(mentioning(problemsFor(range), /wholeRangeContinues.*no assumption says/).length, 1);
});

test('a scenario cannot say the opponent never folds and state a fold rate above 0', () => {
  const contradicted = (rate: number) => {
    const draw = scenarioNamed('fl-flush-draw-counting-outs');
    const stated = `Every raise is priced against an assumed ${rate * 100}% chance that the opponent folds.`;
    draw['assumptions'] = [...(draw['assumptions'] as string[]), stated];
    draw['assumedFoldEquity'] = rate;
    return problemsFor(draw);
  };
  assert.deepEqual(contradicted(0.35), [
    'scenarios[0].assumedFoldEquity: is 0.35, but wholeRangeContinues says the opponent never folds; ' +
      'keep one of the two',
  ]);
  assert.deepEqual(contradicted(0), [], 'control: a rate of 0 says the same thing twice');
});

test('a scenario that sets actions aside says so in an assumption, in one fixed form', () => {
  const setAsideProblems = (scenario: RawScenario) => mentioning(problemsFor(scenario), /actionsSetAside/);
  const river = scenarioNamed('fl-board-plays-itself-river');
  assert.deepEqual(river['actionsSetAside'], ['raise']);
  assert.deepEqual(setAsideProblems(river), [], 'control: the shipped scenario is consistent');

  const undeclared = structuredClone(river);
  undeclared['actionsSetAside'] = undefined;
  assert.equal(mentioning(setAsideProblems(undeclared), /is missing, but an assumption mentions/).length, 1);

  const unsaid = scenarioNamed('rk-high-spr-same-top-pair');
  assert.deepEqual(setAsideProblems(unsaid), [], 'control: no field and no sentence');
  unsaid['actionsSetAside'] = ['bet'];
  assert.deepEqual(setAsideProblems(unsaid), [
    'scenarios[0].actionsSetAside: is ["bet"], so one assumption must be ' +
      '"Betting is not being evaluated here." or end "; betting is not being evaluated here.", ' +
      'and no other may mention what is evaluated, or the learner is not told exactly what the verdict ' +
      'leaves out',
  ]);

  const malformed = structuredClone(river);
  malformed['assumptions'] = 'x';
  assert.deepEqual(setAsideProblems(malformed), [], 'a malformed assumptions list is reported only there');
});

test('a set-aside sentence in other words is refused, not guessed at', () => {
  const withSentences = (sentences: readonly string[], field: unknown) => {
    const scenario = scenarioNamed('fl-board-plays-itself-river');
    const kept = (scenario['assumptions'] as string[]).filter((text) => !/evaluat/.test(text));
    scenario['assumptions'] = [...kept, ...sentences];
    scenario['actionsSetAside'] = field;
    return mentioning(problemsFor(scenario), /actionsSetAside/);
  };
  for (const [sentences, field] of [
    [['Raising is not being evaluated here.'], ['raise']],
    [['You may call or fold; raising is not being evaluated here.'], ['raise']],
    [['Betting and raising are not being evaluated here.'], ['bet', 'raise']],
    [['Betting, calling and raising are not being evaluated here.'], ['bet', 'call', 'raise']],
  ] as const) {
    assert.deepEqual(withSentences(sentences, field), [], `accepted: ${sentences.join(' / ')}`);
  }
  const shipped = 'You may call or fold; raising is not being evaluated here.';
  for (const [sentences, field] of [
    [['Betting or raising is not being evaluated here.'], ['raise']],
    [['Betting, calling and raising are not being evaluated here.'], ['call', 'raise']],
    [['Compared with calling, raising is not being evaluated here.'], ['raise']],
    [['Calling vs. raising is not being evaluated here.'], ['raise']],
    [['One limit: raising is not being evaluated here.'], ['raise']],
    [['Raising is not being evaluated, and neither is betting.'], ['raise']],
    [["Raising isn't evaluated here."], ['raise']],
    [[shipped, 'Betting will not be evaluated either.'], ['raise']],
    [['Raising will not be evaluated here.'], undefined],
    [['Raising is never evaluated here.', 'Rake is not evaluated here.'], undefined],
  ] as const) {
    const problems = withSentences(sentences, field);
    assert.equal(
      problems.length,
      1,
      `${sentences.join(' / ')} with ${JSON.stringify(field)}: ${problems.join('; ')}`,
    );
  }
});

test('actionsSetAside is a list of action names, each reported once', () => {
  const field = (value: unknown) => {
    const scenario = scenarioNamed('fl-board-plays-itself-river');
    scenario['actionsSetAside'] = value;
    return mentioning(problemsFor(scenario), /actionsSetAside/);
  };
  assert.deepEqual(field([]), [
    'scenarios[0].actionsSetAside: must be a non-empty list of action names, or left out',
  ]);
  assert.deepEqual(field('raise'), [
    'scenarios[0].actionsSetAside: must be a non-empty list of action names, or left out',
  ]);
  assert.deepEqual(field(['raise', 'shove']), [
    'scenarios[0].actionsSetAside[1]: expected one of call | bet | raise, got string "shove"',
  ]);
  assert.deepEqual(field(['raise', 'raise']), [
    'scenarios[0].actionsSetAside: names an action more than once',
  ]);
  assert.deepEqual(field(['check']), [
    'scenarios[0].actionsSetAside[0]: expected one of call | bet | raise, got string "check"',
  ]);
});

test('beyondTheCount names both sides of the choice and says what the fold rests on', () => {
  const survival = scenarioNamed('rk-when-survival-outweighs-chip-ev');
  const shipped = { actions: ['fold', 'call'], reason: 'what a finishing place is worth' };
  assert.deepEqual(survival['beyondTheCount'], shipped);
  const problems = (value: unknown) => {
    const scenario = { ...structuredClone(survival), beyondTheCount: value };
    return mentioning(problemsFor(scenario), /beyondTheCount/);
  };
  assert.deepEqual(problems(shipped), [], 'control: the shipped field is accepted');
  assert.deepEqual(problems({ ...shipped, reason: '' }), [
    'scenarios[0].beyondTheCount.reason: string is shorter than 1 characters',
  ]);
  assert.deepEqual(problems({ actions: ['fold', 'call'] }), [
    'scenarios[0].beyondTheCount.reason: expected a string, got undefined',
  ]);
  for (const reason of [' ', 'what a place is worth.', ' what a place is worth']) {
    assert.deepEqual(problems({ ...shipped, reason }), [
      'scenarios[0].beyondTheCount.reason: must be words with no space or full stop at either end',
    ]);
  }
  for (const actions of [
    undefined,
    [],
    ['fold'],
    ['call', 'fold'],
    ['fold', 'call', 'raise'],
    ['fold,call'],
    'fold,call',
  ]) {
    assert.deepEqual(problems({ ...shipped, actions }), [
      'scenarios[0].beyondTheCount.actions: must be ["fold", "call"]',
    ]);
  }
  assert.deepEqual(problems('fold'), ['scenarios[0].beyondTheCount: expected an object, got string "fold"']);
});

test('a fold rate stated in an assumption is the one the scenario declares', () => {
  const stated =
    'Every bet and raise below is priced against an assumed 30% chance that the opponent folds to it.';
  const foldRateProblems = (scenario: RawScenario) => mentioning(problemsFor(scenario), /assumedFoldEquity/);
  const scenario = scenarioNamed('rk-high-spr-same-top-pair');
  assert.deepEqual(foldRateProblems(scenario), []);
  scenario['assumptions'] = [...(scenario['assumptions'] as string[]), stated];
  assert.match(foldRateProblems(scenario).join('\n'), /must be 0\.3: an assumption states a 30% fold rate/);

  scenario['assumedFoldEquity'] = 0.3;
  assert.deepEqual(foldRateProblems(scenario), []);
  scenario['assumedFoldEquity'] = 0.35;
  assert.match(foldRateProblems(scenario).join('\n'), /is 0\.35, but an assumption states a 30% fold rate/);
  scenario['assumedFoldEquity'] = '0.3';
  assert.match(foldRateProblems(scenario).join('\n'), /expected a finite number/);
  scenario['assumedFoldEquity'] = 1.5;
  assert.match(foldRateProblems(scenario).join('\n'), /must be at most 1/);

  const silent = scenarioNamed('rk-high-spr-same-top-pair');
  silent['assumedFoldEquity'] = 0.3;
  assert.match(foldRateProblems(silent).join('\n'), /is 0\.3, but no assumption states the rate/);
});

test("a scenario's board, seat cards and exact range are each refused once", () => {
  // eq-equity-against-one-known-hand: turn, board "Qd 9s 5c 3h", hero QcJd, BTN QhTs, exact QhTs.
  const id = 'eq-equity-against-one-known-hand';
  // `Qd … Ah` parses but is over the length limit. `Qd Qd 5c 3h` repeats a card, and as a board it also
  // repeats the board's Qd. Neither value's cards may reach the clash check.
  const bad = [
    7,
    '',
    '   ',
    ',',
    'Xx',
    'QhTs9c',
    'AhAh',
    'Xx'.repeat(13),
    `Qd${' '.repeat(30)}Ah`,
    'Qd Qd 5c 3h',
  ];
  const cases: [string, string, (scenario: RawScenario, value: unknown) => void][] = [
    ['board', 'scenarios[0].board', (scenario, value) => (scenario['board'] = value)],
    ['hero', 'scenarios[0].seats[0].holeCards', (scenario, value) => (heroOf(scenario)['holeCards'] = value)],
    [
      'opponent seat',
      'scenarios[0].seats[1].holeCards',
      (scenario, value) => (seatLabelled(scenario, 'BTN')['holeCards'] = value),
    ],
    [
      'exact range',
      'scenarios[0].opponentRange.cards',
      (scenario, value) => ((scenario['opponentRange'] as RawScenario)['cards'] = value),
    ],
  ];
  for (const [where, path, edit] of cases) {
    for (const value of bad) {
      // An empty board is preflop, which this turn scenario is not, so it is refused for its length.
      const scenario = scenarioNamed(id);
      edit(scenario, value);
      const problems = problemsFor(scenario);
      const label = `${where} ${JSON.stringify(value)}: ${problems.join('; ')}`;
      assert.equal(
        mentioning(problems, new RegExp(`^${path.replace(/[.[\]]/gu, '\\$&')}:`, 'u')).length,
        1,
        label,
      );
      assert.deepEqual(mentioning(problems, /appears twice/u), [], label);
    }
  }
});

test('a seat holding the same card twice is refused as a holding, not reported as a clash with itself', () => {
  const scenario = scenarioNamed('eq-equity-against-one-known-hand');
  heroOf(scenario)['holeCards'] = 'AhAh';
  assert.deepEqual(problemsFor(scenario), [
    'scenarios[0].seats[0].holeCards: a holding is two different cards, got "AhAh"',
  ]);
});

test('a refused hand or board is not used as blockers for a notation range', () => {
  // On board "Qd 9s 5c 3h", "AA" can be dealt unless a refused value's aces are counted as blockers.
  const edits: [string, (scenario: RawScenario) => void][] = [
    ['hero of three aces', (scenario) => (heroOf(scenario)['holeCards'] = 'AsAhAd')],
    ['five-card board on the turn', (scenario) => (scenario['board'] = 'As Ah Ad 9s 5c')],
  ];
  for (const [name, edit] of edits) {
    const scenario = scenarioNamed('eq-equity-against-one-known-hand');
    scenario['opponentRange'] = { kind: 'notation', notation: 'AA', label: 'aces' };
    edit(scenario);
    const problems = problemsFor(scenario);
    assert.equal(problems.length, 1, `${name}: ${problems.join('; ')}`);
  }
});

test("an exact range of hero's own cards is refused, not read as restating a seat", () => {
  // Hero holds QcJd. The analysis cannot deal an opponent hero's cards, so this must fail at load.
  const scenario = scenarioNamed('eq-equity-against-one-known-hand');
  scenario['opponentRange'] = { kind: 'exact', cards: 'QcJd' };
  assert.deepEqual(problemsFor(scenario), [
    "scenarios[0]: card Qc appears twice — in seat 1's hole cards and in the opponent range",
    "scenarios[0]: card Jd appears twice — in seat 1's hole cards and in the opponent range",
  ]);
});

test("an exact range of a folded seat's cards is refused, since no live opponent can hold them", () => {
  // BTN holds QhTs and the range restates it. Folding BTN and seating a live opponent leaves the range
  // naming cards that are out of the hand.
  const scenario = scenarioNamed('eq-equity-against-one-known-hand');
  seatLabelled(scenario, 'BTN')['folded'] = true;
  (scenario['seats'] as unknown[]).push({ seat: 4, label: 'CO', stack: 1000 });
  assert.deepEqual(mentioning(problemsFor(scenario), /appears twice/u), [
    "scenarios[0]: card Qh appears twice — in seat 5's hole cards and in the opponent range",
    "scenarios[0]: card Ts appears twice — in seat 5's hole cards and in the opponent range",
  ]);
});

test('a scenario that offers only a call or a fold has set raising aside', () => {
  let offers = 0;
  for (const scenario of content().scenarios) {
    const twoWay =
      /\b(?:between|only|either) (?:to )?(?:call|fold)(?:ing)? (?:and|or) (?:to )?(?:call|fold)(?:ing)?\b/iu;
    if (!scenario.assumptions.some((line) => twoWay.test(line))) continue;
    offers += 1;
    assert.ok(scenario.actionsSetAside?.includes('raise'), `${scenario.id} is graded against a raise too`);
  }
  assert.ok(offers > 0, 'no scenario makes the offer');
});

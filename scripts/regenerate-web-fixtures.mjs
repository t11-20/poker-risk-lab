#!/usr/bin/env node
/**
 * Regenerates the computed figures inside `apps/web/src/fixtures/`, the copy the web client renders
 * when the API is unreachable.
 *
 *   node scripts/regenerate-web-fixtures.mjs            # rewrite the fixtures
 *   node scripts/regenerate-web-fixtures.mjs --check    # report drift, change nothing
 *
 * `apps/api/test/web-fixture-figures.test.ts` guards the table and review figures; if the two disagree, the guard
 * wins, and the rebuild duplicates its helpers so one edit cannot move both. The Legends demo has no such second
 * guard: `--check`, run by `scripts/regenerate-web-fixtures.test.mjs`, is what holds it.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { demoOpponentRange, demoStoredHand } from './legends-demo-hand.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = join(REPO, 'apps/web/src/fixtures');
const CHECK_ONLY = process.argv.includes('--check');

// By path, because the repository root is not a workspace project and cannot resolve `@prl/*`.
const fromRepo = (rel) => import(pathToFileURL(join(REPO, rel)).href);

// From `src/`, not `dist/`, so a stale build cannot make stale fixtures look current. An mtime
// staleness check was rejected because `tsc` leaves an unchanged output's timestamp alone.
const { buildCoachReport, coachSpotForView, deriveContestablePot, exactRange, LIVE_COACH_POLICY } =
  await fromRepo('packages/poker-math/src/index.ts');
const { parseCards } = await fromRepo('packages/poker-engine/src/index.ts');
const { readSituation, SCENARIO_ANALYSIS_SAMPLES, SCENARIO_ANALYSIS_SEED } = await fromRepo(
  'packages/content/src/index.ts',
);
const { buildHandReview, reviewAssumption } = await fromRepo('apps/api/src/review/build-review.ts');

// The API builders resolve workspace imports to dist, so both fixture paths need stale-build probes.
const REVIEW_ENTRIES = ['build-review.ts', 'build-comparison.ts'].map((file) =>
  join(REPO, 'apps/api/src/review', file),
);

/** Workspace value imports of the entries and every module they reach by relative path. */
function workspaceImportsReachedFrom(entries) {
  const reached = new Map();
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(file, 'utf8');
    for (const [, kind, clause, from] of source.matchAll(
      /^import\s+(type\s+)?([^;]*?)\s+from\s+'([^']+)';/gmsu,
    )) {
      if (kind !== undefined) continue;
      if (from.startsWith('.')) visit(join(dirname(file), from));
      if (!from.startsWith('@prl/')) continue;
      const named = /^\{([^}]*)\}$/su.exec(clause.trim());
      if (named === null)
        throw new Error(`${file}: cannot list what \`import ${clause}\` reads from ${from}`);
      const names = reached.get(from) ?? new Set();
      reached.set(from, names);
      for (const specifier of named[1].split(',').map((part) => part.trim())) {
        if (specifier !== '' && !specifier.startsWith('type ')) names.add(specifier.split(/\s+as\s+/u)[0]);
      }
    }
  };
  for (const entry of entries) visit(entry);
  return new Map(
    [...reached].filter(([, names]) => names.size > 0).map(([from, names]) => [from, [...names].sort()]),
  );
}

const PROBE = {
  heroCards: parseCards('Ah 6h'),
  board: parseCards('Kh 9h 4s 2c'),
  street: 'turn',
  opponents: [{ label: 'the opponent', range: exactRange(parseCards('Kd 9c')) }],
  pot: 220,
  contestablePot: 220,
  toCall: 80,
  heroCommittedThisStreet: 0,
  heroStack: 300,
  opponentStacks: [{ behind: 300, committedThisStreet: 80 }],
  bigBlind: 10,
};
// The pinned live views, then one where seat 2 is all in for less, so it has a `winnable` side.
const COACH_VIEWS = [
  ...JSON.parse(readFileSync(join(REPO, 'packages/poker-math/test/fixtures/coach-views.json'), 'utf8')).map(
    (pinned) => pinned.view,
  ),
  {
    street: 'turn',
    board: PROBE.board,
    config: { bigBlind: PROBE.bigBlind },
    toAct: 0,
    potTotal: 690,
    amountToCall: 300,
    minimumRaiseTo: 600,
    legalActions: [{ type: 'fold' }, { type: 'call' }, { type: 'raise' }],
    seats: [
      { seat: 0, committedTotal: 100, status: 'active', stack: 600, committedThisStreet: 0 },
      { seat: 1, committedTotal: 400, status: 'active', stack: 100, committedThisStreet: 300 },
      { seat: 2, committedTotal: 150, status: 'allIn', stack: 0, committedThisStreet: 50 },
      { seat: 3, committedTotal: 40, status: 'folded', stack: 900, committedThisStreet: 0 },
    ].map((seat) => ({
      ...seat,
      isSelf: seat.seat === 0,
      holeCards: seat.seat === 0 ? PROBE.heroCards : null,
    })),
  },
];
const COACH_SPOTS = COACH_VIEWS.map((view) => {
  const reading = coachSpotForView(view, LIVE_COACH_POLICY);
  if (reading.kind !== 'spot') throw new Error(`a probe view was refused: ${reading.refusal.kind}`);
  return reading.spot;
});
// Seat 0 to act, as [bet level, its own chips in, its stack, its last level, last full raise, increment,
// opponent's stack]: opening, facing a raise, reopened or not after a short all-in, short, and uncallable.
const BETTING = [
  [0, 0, 500, null, 0, 0, 400],
  [30, 10, 500, null, 30, 20, 400],
  [150, 100, 500, 100, 100, 90, 400],
  [220, 100, 500, 100, 100, 90, 400],
  [30, 10, 35, null, 30, 20, 400],
  [30, 10, 15, null, 30, 20, 400],
  [30, 10, 500, null, 30, 20, 0],
  [30, 30, 500, 30, 30, 20, 0],
].map(([betLevel, committed, stack, lastActedAtBetLevel, lastFullRaiseBetLevel, increment, behind]) => ({
  config: { bigBlind: 10 },
  toAct: 0,
  betLevel,
  lastFullRaiseBetLevel,
  lastFullRaiseIncrement: increment,
  seats: [
    { seat: 0, status: 'active', stack, committedThisStreet: committed, lastActedAtBetLevel },
    {
      seat: 1,
      status: behind === 0 ? 'allIn' : 'active',
      stack: behind,
      committedThisStreet: betLevel,
      lastActedAtBetLevel: betLevel,
    },
  ],
}));
const CARD_NAMES = [...'23456789TJQKA'].flatMap((rank) => [...'cdhs'].map((suit) => `${rank}${suit}`));
// A reveal built by src, then the same with one salt digit flipped and with a foreign version.
const srcEngine = await fromRepo('packages/poker-engine/src/index.ts');
const committed = srcEngine.commitToDeckOrder(
  'fixtures-probe',
  Array.from({ length: 52 }, (_unused, index) => 51 - index),
  Uint8Array.from({ length: 52 * 32 }, (_unused, index) => (index * 7 + 3) % 256),
);
const REVEAL = srcEngine.revealPositions(committed.commitment, committed.secret, [0, 1, 5, 9, 51]);
const REVEALS = [
  REVEAL,
  {
    ...REVEAL,
    cards: REVEAL.cards.map((card, i) =>
      i === 2 ? { ...card, saltHex: `f${card.saltHex.slice(1)}` } : card,
    ),
  },
  { ...REVEAL, commitment: { ...REVEAL.commitment, version: 'prl-deck-v1' } },
];
/** A refusal as a value, since a build that starts or stops throwing on an input has changed. */
const orThrown = (compute) => {
  try {
    return compute();
  } catch (error) {
    return `throws ${error?.name}: ${error?.message}`;
  }
};

// A contested main pot, a one-seat pot of uncalled chips, a fold-out and an interrupted hand.
const SETTLED = [false, true].flatMap((endedByFold) =>
  [false, true].map((abandoned) => ({
    endedByFold,
    abandoned,
    pots: [
      { index: 0, eligibleSeats: [0, 1] },
      { index: 1, eligibleSeats: [2] },
    ],
    awards: [
      { potIndex: 0, seat: 1 },
      { potIndex: 1, seat: 2 },
    ],
  })),
);

const srcAi = await fromRepo('packages/poker-ai/src/index.ts');
const profile = srcAi.PROFILES[0];
const comparisonReport = buildCoachReport(PROBE);
const COMPARISON_PROBE = {
  handId: 'fixtures-probe',
  handNumber: 1,
  holeCards: PROBE.heroCards,
  board: PROBE.board,
  decisions: [
    {
      sequence: 1,
      seat: 0,
      action: { type: 'call' },
      decision: null,
      view: {
        handId: 'fixtures-probe',
        viewerSeat: 0,
        toAct: 0,
        config: { bigBlind: PROBE.bigBlind },
        street: PROBE.street,
        potTotal: PROBE.pot,
        amountToCall: PROBE.toCall,
        legalActions: [{ type: 'call' }, { type: 'fold' }],
        // The comparison prices the call against the pot this seat can win, read from the seats.
        seats: [
          { seat: 0, status: 'active', stack: PROBE.heroStack, committedThisStreet: 0, isSelf: true },
          { seat: 1, status: 'active', stack: 300, committedThisStreet: PROBE.toCall, isSelf: false },
        ],
      },
    },
  ],
  userSeat: 0,
  profile,
  disclosure: srcAi.profileDisclosure(profile.naming, 'archetype'),
  chipResult: -PROBE.toCall,
  analyse: () => comparisonReport,
};

const DIST_PROBES = {
  '@prl/contracts': {
    showdownWinners: (contracts) => SETTLED.map((result) => contracts.showdownWinners(result)),
  },
  '@prl/poker-math': {
    buildCoachReport: (math) => math.buildCoachReport(PROBE),
    coachInputFor: (math) => COACH_SPOTS.map((spot) => math.coachInputFor(spot)),
    coachSpotForView: (math) => COACH_VIEWS.map((view) => math.coachSpotForView(view, LIVE_COACH_POLICY)),
    LIVE_COACH_POLICY: (math) => math.LIVE_COACH_POLICY,
    rangeNameOf: (math) => COACH_SPOTS.map((spot) => math.rangeNameOf(spot.opponents[0].range)),
  },
  '@prl/poker-ai': {
    buildHandComparison: (ai) => ai.buildHandComparison(COMPARISON_PROBE),
    ComparisonError: (ai) => {
      const error = new ai.ComparisonError('comparison probe');
      return { isError: error instanceof Error, name: error.name, message: error.message };
    },
    PROFILES: (ai) => ai.PROFILES,
    profileDisclosure: (ai) =>
      srcAi.PROFILES.map(({ naming }) => [
        ai.profileDisclosure(naming, 'archetype'),
        ai.profileDisclosure(naming, 'attributed'),
      ]),
  },
  '@prl/poker-engine': {
    COMMITMENT_VERSION: (engine) => engine.COMMITMENT_VERSION,
    cardToString: (engine) => CARD_NAMES.map((_name, card) => engine.cardToString(card)),
    amountToCall: (engine) => BETTING.map((state) => engine.amountToCall(state, state.seats[0])),
    legalActions: (engine) => BETTING.map((state) => engine.legalActions(state, 0)),
    minimumRaiseTo: (engine) => BETTING.map((state) => engine.minimumRaiseTo(state)),
    DECK_SIZE: (engine) => engine.DECK_SIZE,
    orderFrom: (engine) =>
      [0, 3, 4, 5].map((from) => [
        engine.orderFrom(from, 6, [0, 2, 3, 5]),
        engine.orderFrom(from, 9, [1, 5, 8]),
      ]),
    PROOF_LENGTH: (engine) => engine.PROOF_LENGTH,
    parseCard: (engine) => CARD_NAMES.map((name) => engine.parseCard(name)),
    verifyDeckReveal: (engine) => REVEALS.map((reveal) => engine.verifyDeckReveal(reveal)),
  },
};

{
  const reached = workspaceImportsReachedFrom(REVIEW_ENTRIES);
  const unprobed = [...reached].flatMap(([from, names]) =>
    names.filter((name) => !(name in (DIST_PROBES[from] ?? {}))).map((name) => `${from} ${name}`),
  );
  if (reached.size === 0 || unprobed.length > 0) {
    console.error(
      `The hand review reads ${unprobed.join(', ') || 'nothing'} from a workspace dist and no probe here ` +
        'runs it, so a stale build of it would pass unseen.\n' +
        'Add a probe for each to DIST_PROBES in scripts/regenerate-web-fixtures.mjs.',
    );
    process.exit(78);
  }
  for (const [from, names] of reached) {
    const dir = `packages/${from.slice('@prl/'.length)}`;
    const fromSrc = await fromRepo(`${dir}/src/index.ts`);
    const fromDist = await fromRepo(`${dir}/dist/index.js`);
    for (const name of names) {
      // A probe that throws as a whole compares two identical errors and has checked nothing.
      const fromSrcAnswer = JSON.stringify(DIST_PROBES[from][name](fromSrc));
      if (fromSrcAnswer !== JSON.stringify(orThrown(() => DIST_PROBES[from][name](fromDist)))) {
        console.error(
          `${dir}/dist disagrees with its src on ${name}, and a fixture builder reads the built copy.\n` +
            'The hand-review fixtures would be compared against a stale engine and called current.\n' +
            `Run: pnpm --filter ./${dir} build`,
        );
        process.exit(78);
      }
    }
    console.log(`${from} dist agrees with src on ${names.join(', ')}.`);
  }
}

const { buildLegendComparison } = await fromRepo('apps/api/src/review/build-comparison.ts');
const load = (file) => import(pathToFileURL(join(FIXTURES, file)).href);

// Imported from `@prl/content`, which owns the pair that `routes/content.ts` also serves.
const SCENARIO_SAMPLES = SCENARIO_ANALYSIS_SAMPLES;
const SCENARIO_SEED = SCENARIO_ANALYSIS_SEED;

const opponentLabelFor = (scenario) =>
  scenario.opponentRange.kind === 'exact' ? 'the opponent' : scenario.opponentRange.label;

function reportForScenario(scenario) {
  const situation = readSituation(scenario);
  const heroSeat = scenario.seats.find((seat) => seat.isHero === true);
  return buildCoachReport({
    heroCards: [...situation.heroCards],
    board: [...situation.board],
    street: scenario.street,
    opponents: [
      {
        label: opponentLabelFor(scenario),
        range: situation.opponentRange,
        ...(scenario.opponentRange.kind === 'exact' ? {} : { rangeName: scenario.opponentRange.label }),
      },
    ],
    pot: situation.pot,
    // The pot hero can win, which is below `situation.pot` only when hero is all-in for less than the
    // bet. Mirrors `routes/content.ts`.
    contestablePot: deriveContestablePot({
      pot: situation.pot,
      toCall: situation.toCall,
      heroCommittedThisStreet: scenario.committedThisStreet?.[heroSeat?.seat ?? -1] ?? 0,
      heroStack: situation.heroStack,
      opponentStacks: [...situation.opponentStacks],
    }),
    toCall: situation.toCall,
    heroCommittedThisStreet: scenario.committedThisStreet?.[heroSeat?.seat ?? -1] ?? 0,
    heroStack: situation.heroStack,
    opponentStacks: [...situation.opponentStacks],
    bigBlind: scenario.bigBlind,
    ...(scenario.wholeRangeContinues === true ? { wholeRangeContinues: true } : {}),
    ...(scenario.assumedFoldEquity === undefined ? {} : { assumedFoldEquity: scenario.assumedFoldEquity }),
    samples: SCENARIO_SAMPLES,
    seed: SCENARIO_SEED,
  });
}

const REVIEW_CONFIG = { smallBlind: 10, bigBlind: 20, ante: 0, maxSeats: 6 };
const REVIEW_BUTTON_SEAT = 0;
const REVIEW_VIEWER = 'usr-you';

function reviewActionRows(review) {
  const rows = [];
  let potAfter = null;
  let street = null;
  let betLevel = REVIEW_CONFIG.bigBlind;
  for (const decision of review.decisions) {
    if (decision.street !== street) {
      street = decision.street;
      betLevel = decision.street === 'preflop' ? REVIEW_CONFIG.bigBlind : 0;
    }
    if (decision.to !== null) betLevel = Math.max(betLevel, decision.to);
    const potBefore = potAfter ?? decision.potBefore;
    const nextPotAfter = potBefore + decision.amountPaid;
    potAfter = nextPotAfter;
    rows.push({
      sequence: decision.sequence,
      street: decision.street,
      seat: decision.seat,
      action_type: decision.action,
      action_to: decision.to,
      amount_paid: decision.amountPaid,
      bet_level_after: betLevel,
      pot_after: nextPotAfter,
      was_automatic: decision.wasAutomatic,
      automatic_reason: decision.automaticReason ?? null,
    });
  }
  return rows;
}

const reviewSeatRows = (review) =>
  review.seats.map((seat) => ({
    seat: seat.seat,
    user_id: seat.seat === 0 ? REVIEW_VIEWER : `usr-bot-${seat.seat}`,
    display_name: seat.displayName,
    is_bot: seat.isBot,
    starting_stack: seat.startingStack,
    hole_cards: seat.holeCards === null ? null : [...seat.holeCards],
    net_result: seat.net,
    status: 'active',
    showed_down: seat.showedDown,
  }));

// One contested pot between the seats that showed, paid to the fixture's own winners.
const storedResult = (review) => ({
  endedByFold: review.hand.endedByFold,
  pots: [
    {
      index: 0,
      amount: review.hand.potTotal,
      eligibleSeats: review.seats.filter((seat) => seat.showedDown).map((seat) => seat.seat),
    },
  ],
  awards: review.showdownWinners.map((seat) => ({ potIndex: 0, seat })),
});

const rebuildReview = (review) =>
  buildHandReview(
    {
      hand: {
        id: review.hand.id,
        room_id: review.hand.roomId,
        hand_number: review.hand.handNumber,
        board: [...review.hand.board],
        result: storedResult(review),
        started_at: review.hand.startedAt,
        completed_at: review.hand.completedAt,
        button_seat: REVIEW_BUTTON_SEAT,
        config: REVIEW_CONFIG,
        commitment_root: review.commitmentRoot,
        commitment_context: review.commitmentContext,
        street: review.decisions.at(-1)?.street ?? 'preflop',
        reveal: review.reveal,
      },
      seats: reviewSeatRows(review),
      actions: reviewActionRows(review),
      viewerUserId: REVIEW_VIEWER,
      maxPotAfter: review.hand.potTotal,
    },
    { budgetMs: 600_000, maxAnalysedDecisions: 32 },
  );

function emit(value, indent = 0) {
  const pad = '  '.repeat(indent);
  const inner = '  '.repeat(indent + 1);
  if (value === null) return 'null';
  if (typeof value === 'number') return Object.is(value, -0) ? '0' : String(value);
  if (typeof value === 'boolean') return String(value);
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    return `[\n${value.map((v) => `${inner}${emit(v, indent + 1)}`).join(',\n')},\n${pad}]`;
  }
  const entries = Object.entries(value).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return '{}';
  const body = entries
    .map(
      ([k, v]) => `${inner}${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${emit(v, indent + 1)}`,
    )
    .join(',\n');
  return `{\n${body},\n${pad}}`;
}

// Replaces the body of `export const <name>...= { … };` and leaves the comments around it intact.
function spliceConstant(source, name, literal) {
  const lines = source.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`export const ${name}`));
  if (start === -1) throw new Error(`${name} not found`);
  let end = -1;
  for (let i = start; i < lines.length; i++) {
    if (lines[i] === '};') {
      end = i;
      break;
    }
  }
  if (end === -1) throw new Error(`${name} has no terminator`);
  const header = lines[start].replace(/\{\s*$/, '').trimEnd();
  return [...lines.slice(0, start), `${header} ${literal};`, ...lines.slice(end + 1)].join('\n');
}

function analyseDemoDecision(task) {
  const { kind: _kind, spec, ...rest } = task;
  const heroCards = [...spec.heroCards];
  const board = [...spec.board];
  return buildCoachReport({
    ...rest,
    heroCards,
    board,
    opponents: [{ label: 'opponent 1', range: demoOpponentRange(task.street, heroCards, board) }],
    samples: task.street === 'preflop' ? 8_000 : 12_000,
  });
}

async function buildDemoComparison() {
  const outcome = await buildLegendComparison({
    ...demoStoredHand(),
    viewerUserId: 'usr-demo-learner',
    botProfiles: new Map([['usr-demo-legend', 'patient-technician']]),
    namingMode: 'archetype',
    budgetMs: 600_000,
    analyse: analyseDemoDecision,
    onAnalysisSkipped: (detail) => {
      throw new Error(`demo analysis skipped at sequence ${detail.sequence}: ${detail.reason}`);
    },
  });
  if (!outcome.ok) throw new Error(`the demo hand was refused: ${outcome.detail}`);
  return outcome.comparison;
}

// The review route appends the live Coach's range after the callback. The demo's stated range is
// street-specific instead, and the Coach report already names it in its own assumptions.
function withoutReviewAssumption(report) {
  return {
    ...report,
    assumptions: report.assumptions.filter((assumption) => assumption !== reviewAssumption()),
  };
}

function mergeDemoAuthoredReasoning(generated, stored) {
  const reasoning = new Map(
    stored.decisions
      .filter((decision) => decision.modelReasoning !== null)
      .map((decision) => [decision.sequence, decision.modelReasoning]),
  );
  return {
    ...generated,
    decisions: generated.decisions.map((decision) => ({
      ...decision,
      modelReasoning: decision.modelAction === null ? null : (reasoning.get(decision.sequence) ?? null),
      analysis: decision.analysis === null ? null : withoutReviewAssumption(decision.analysis),
    })),
  };
}

const drift = [];

const legendsPath = join(FIXTURES, 'legends.ts');
const legendsSource = readFileSync(legendsPath, 'utf8');
const legendsModule = await import(pathToFileURL(legendsPath).href);
const generatedDemo = mergeDemoAuthoredReasoning(
  await buildDemoComparison(),
  legendsModule.HAND_COMPARISON_FIXTURE,
);
const legendsDrift = JSON.stringify(legendsModule.HAND_COMPARISON_FIXTURE) !== JSON.stringify(generatedDemo);

const scenariosModule = await load('scenarios.ts');
const analysis = {};
for (const scenario of scenariosModule.LAB_SCENARIOS) {
  const rebuilt = reportForScenario(scenario);
  const stored = scenariosModule.LAB_SCENARIO_ANALYSIS[scenario.id];
  if (JSON.stringify(stored) !== JSON.stringify(rebuilt)) drift.push(`scenarios.ts  ${scenario.id}`);
  analysis[scenario.id] = rebuilt;
}

const reviewModule = await load('review.ts');
const reviews = {};
for (const name of ['REVIEW_HAND_SHOWDOWN', 'REVIEW_HAND_FOLDED']) {
  const stored = reviewModule[name];
  const rebuilt = rebuildReview(stored);
  const merged = {
    ...stored,
    decisions: stored.decisions.map((d, i) => ({ ...d, analysis: rebuilt.decisions[i].analysis })),
  };
  const a = JSON.stringify(stored.decisions.map((d) => d.analysis));
  const b = JSON.stringify(rebuilt.decisions.map((d) => d.analysis));
  if (a !== b) drift.push(`review.ts     ${name}`);
  // Authored by hand, so only checked: the deck proof's hole positions follow from it.
  if (stored.buttonSeat !== rebuilt.buttonSeat) {
    throw new Error(
      `review.ts ${name}: buttonSeat ${stored.buttonSeat} is not the rebuilt ${rebuilt.buttonSeat}`,
    );
  }
  reviews[name] = merged;
}

const hasAnalysisDrift = drift.length > 0;
if (legendsDrift) drift.push('legends.ts    HAND_COMPARISON_FIXTURE');
if (drift.length === 0) {
  console.log('web fixtures are already the analysis the engine produces today');
  process.exit(0);
}
console.log(`stale computed figures in ${drift.length} place(s):`);
for (const d of drift) console.log(`  · ${d}`);

if (CHECK_ONLY) {
  console.error('\n--check: not rewriting. Run without --check to regenerate.');
  process.exit(1);
}

if (legendsDrift) {
  writeFileSync(legendsPath, spliceConstant(legendsSource, 'HAND_COMPARISON_FIXTURE', emit(generatedDemo)));
}

if (hasAnalysisDrift) {
  let scenariosSource = readFileSync(join(FIXTURES, 'scenarios.ts'), 'utf8');
  scenariosSource = spliceConstant(scenariosSource, 'LAB_SCENARIO_ANALYSIS', emit(analysis));
  writeFileSync(join(FIXTURES, 'scenarios.ts'), scenariosSource);

  let reviewSource = readFileSync(join(FIXTURES, 'review.ts'), 'utf8');
  for (const name of ['REVIEW_HAND_SHOWDOWN', 'REVIEW_HAND_FOLDED']) {
    reviewSource = spliceConstant(reviewSource, name, emit(reviews[name]));
  }
  writeFileSync(join(FIXTURES, 'review.ts'), reviewSource);
}

console.log('\nregenerated. Run `pnpm run format` then the fixture guard.');

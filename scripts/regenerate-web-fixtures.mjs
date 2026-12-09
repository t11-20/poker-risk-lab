#!/usr/bin/env node
/**
 * Regenerates the computed figures inside `apps/web/src/fixtures/`, the copy the web client renders
 * when the API is unreachable.
 *
 *   node scripts/regenerate-web-fixtures.mjs            # rewrite the fixtures
 *   node scripts/regenerate-web-fixtures.mjs --check    # report drift, change nothing
 *
 * `apps/api/test/web-fixture-figures.test.ts` is the guard; if the two disagree, the guard wins.
 * The hand-review rebuild duplicates the guard's helpers on purpose, so one edit cannot move both.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = join(REPO, 'apps/web/src/fixtures');
const CHECK_ONLY = process.argv.includes('--check');

// By path, because the repository root is not a workspace project and cannot resolve `@prl/*`.
const fromRepo = (rel) => import(pathToFileURL(join(REPO, rel)).href);

// From `src/`, not `dist/`, so a stale build cannot make stale fixtures look current. An mtime
// staleness check was rejected because `tsc` leaves an unchanged output's timestamp alone.
const { buildCoachReport, deriveContestablePot, exactRange } = await fromRepo(
  'packages/poker-math/src/index.ts',
);
const { cardToString, parseCards } = await fromRepo('packages/poker-engine/src/index.ts');
const { readSituation, SCENARIO_ANALYSIS_SAMPLES, SCENARIO_ANALYSIS_SEED } = await fromRepo(
  'packages/content/src/index.ts',
);
const { buildHandReview } = await fromRepo('apps/api/src/review/build-review.ts');

// `buildHandReview` imports `@prl/*` through node_modules, which resolves to `dist/`. So every value
// that path imports is run from both builds, and a `dist/` that answers differently is refused.
const REVIEW_ENTRY = join(REPO, 'apps/api/src/review/build-review.ts');

/** Value names `entry`, and every module it imports by relative path, take from each `@prl/*` package. */
function workspaceImportsReachedFrom(entry) {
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
  visit(entry);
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
// Seat 2 is all in for less, so it has a `winnable` side; seat 3 folded and seat 1 can still act.
const PROBE_SEATS = [
  { seat: 0, committedTotal: 400, status: 'active', stack: 600, committedThisStreet: 300 },
  { seat: 1, committedTotal: 400, status: 'active', stack: 100, committedThisStreet: 300 },
  { seat: 2, committedTotal: 150, status: 'allIn', stack: 0, committedThisStreet: 50 },
  { seat: 3, committedTotal: 40, status: 'folded', stack: 900, committedThisStreet: 0 },
];
// [toCall, committed, stack, opponent behind]: both sides of each branch, and a stack that only reaches the bet.
const PROBE_SPOTS = [
  [0, 0, 500, 400],
  [0, 0, 0, 400],
  [50, 20, 500, 0],
  [50, 20, 40, 9],
  [50, 20, 50, 9],
  [50, 20, 51, 9],
].map(([toCall, heroCommittedThisStreet, heroStack, behind]) => ({
  toCall,
  heroCommittedThisStreet,
  heroStack,
  opponentStacks: [{ behind, committedThisStreet: heroCommittedThisStreet + toCall }],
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
const CONTESTABLE = [
  { heroSeat: 0, callAmount: 40, potTotal: 400 },
  { heroSeat: 0, callAmount: 100, potTotal: 400 },
  { heroSeat: 2, callAmount: 0, potTotal: 400 },
].map((input) => ({
  ...input,
  seats: [
    { seat: 0, committedThisStreet: 0, status: 'active' },
    { seat: 1, committedThisStreet: 300, status: 'allIn' },
    { seat: 2, committedThisStreet: 20, status: 'folded' },
  ],
}));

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

const DIST_PROBES = {
  '@prl/contracts': {
    showdownWinners: (contracts) => SETTLED.map((result) => contracts.showdownWinners(result)),
  },
  '@prl/poker-math': {
    buildCoachReport: (math) => math.buildCoachReport(PROBE),
    deriveLegalActions: (math) => PROBE_SPOTS.map((spot) => math.deriveLegalActions(spot)),
    opponentStackAt: (math) => [1, 2, 3].map((seat) => math.opponentStackAt(PROBE_SEATS, seat)),
    parseRange: (math) => math.parseRange(REVIEW_OPPONENT_RANGE, parseCards('Ah Kd 7c')),
  },
  '@prl/poker-engine': {
    COMMITMENT_VERSION: (engine) => engine.COMMITMENT_VERSION,
    cardToString: (engine) => CARD_NAMES.map((_name, card) => engine.cardToString(card)),
    contestablePotFor: (engine) =>
      CONTESTABLE.map((input) => orThrown(() => engine.contestablePotFor(input))),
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

const { REVIEW_OPPONENT_RANGE } = await fromRepo('apps/api/src/review/build-review.ts');
{
  const reached = workspaceImportsReachedFrom(REVIEW_ENTRY);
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
          `${dir}/dist disagrees with its src on ${name}, and \`buildHandReview\` reads the built copy.\n` +
            'The hand-review fixtures would be compared against a stale engine and called current.\n' +
            `Run: pnpm --filter ./${dir} build`,
        );
        process.exit(78);
      }
    }
    console.log(`${from} dist agrees with src on ${names.join(', ')}.`);
  }
}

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
    opponents: [{ label: opponentLabelFor(scenario), range: situation.opponentRange }],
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

const drift = [];

const legendsPath = join(FIXTURES, 'legends.ts');
const legendsSource = readFileSync(legendsPath, 'utf8');
const demoField =
  /^(export const HAND_COMPARISON_FIXTURE: HandComparison = \{\n(?: {2}(?:handId|handNumber):[^\n]*\n){2})(?: {2}holeCards:[^\n]*\n)?/mu;
if (!demoField.test(legendsSource)) throw new Error('HAND_COMPARISON_FIXTURE header not found');
const demoCards = parseCards('Ah Kh').map(cardToString);
const updatedLegends = legendsSource.replace(
  demoField,
  (_, header) => `${header}  holeCards: [${demoCards.map((card) => `'${card}'`).join(', ')}],\n`,
);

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
  reviews[name] = merged;
}

const hasAnalysisDrift = drift.length > 0;
if (updatedLegends !== legendsSource) drift.push('legends.ts    HAND_COMPARISON_FIXTURE.holeCards');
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

if (updatedLegends !== legendsSource) writeFileSync(legendsPath, updatedLegends);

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

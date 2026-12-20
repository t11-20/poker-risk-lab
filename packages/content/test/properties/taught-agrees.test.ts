/**
 * What the content teaches, recomputed by `oracle.ts` rather than by the helpers that built it.
 * Each checker is a pure function from a bundle to a list of problems, so every test runs it on the
 * shipped bundle (expect none) and on mutated copies (expect the named problem): a checker that
 * stops seeing anything fails here instead of going quiet. Labels follow the hardening brief.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type ContentBundle, type LiveCalculation, type Scenario, withinTolerance } from '@prl/contracts';
import {
  applyAction,
  createDeterministicRandomForTests,
  evaluate,
  type HandState,
  legalActions,
  parseCards,
  startHand,
} from '@prl/poker-engine';
import {
  computeOuts,
  DEFAULT_AHEAD_THRESHOLD,
  DEFAULT_CLEAN_THRESHOLD,
  equity,
  evOfBet,
  evOfCall,
  exactRange,
  icmEquity,
  potOdds,
  projectResults,
  riskOfRuin,
  ruleOf24,
  stackToPotRatio,
} from '@prl/poker-math';
import { collectContentProblems, content, type RawContent, readRawContent } from '../../src/index.ts';
import {
  bestScore,
  CATEGORY,
  type Combo,
  cardsOf,
  cardText,
  categoryOfScore,
  classOfCombo,
  exactEquity,
  expandRange,
  icmShares,
  normalBelow,
  type OracleCard,
  rankFromChar,
  rankOf,
  ruinForever,
  ruinWithin,
  sampleSpread,
  WORD_NUMBERS,
} from './oracle.ts';

type Bundle = ContentBundle;
type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> };

const shipped = (): Mutable<Bundle> => structuredClone(content()) as Mutable<Bundle>;

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function scenarioIn(bundle: Mutable<Bundle>, id: string): Mutable<Scenario> {
  const found = bundle.scenarios.find((one) => one.id === id);
  assert.ok(found !== undefined, `no scenario "${id}"`);
  return found;
}

/** Replaces `from` in the one string of the bundle that says it, so a mutant edits one shipped sentence. */
const rewriteOnce =
  (from: string, to: string) =>
  (bundle: Mutable<Bundle>): void => {
    let found = 0;
    const walk = (node: unknown): void => {
      if (typeof node !== 'object' || node === null) return;
      const record = node as Record<string, unknown>;
      for (const [key, value] of Object.entries(record)) {
        if (typeof value === 'string' && value.includes(from)) {
          found += value.split(from).length - 1;
          record[key] = value.split(from).join(to);
        } else walk(value);
      }
    };
    walk(bundle);
    assert.equal(found, 1, `the bundle says "${from}" ${found} times`);
  };

const sentencesOf = (text: string): string[] =>
  text
    .split(/(?<=[.!?])\s+/)
    .map((one) => one.trim())
    .filter((one) => one !== '');

/** Words that reverse what a sentence asserts; "hardly" and its kin turn a claim into its opposite too. */
const NEGATION =
  /\b(?:not|never|no|nor|neither|none|nowhere|cannot|hardly|rarely|seldom|barely|scarcely)\b|n't\b/i;

interface ReadSentence {
  readonly where: string;
  readonly sentence: string;
}

/**
 * A shape regex matches a sentence by its topic, so "is not a loss" still matches "is a loss". Every sentence
 * a checker read must carry no negation outside the phrases it names; a hedge with no negation word ("only in
 * theory", "it is a myth that") is invisible to this lexical guard.
 */
function negationProblems(read: readonly ReadSentence[], owned: readonly RegExp[]): string[] {
  const problems: string[] = [];
  for (const { where, sentence } of read) {
    const rest = owned.reduce((text, phrase) => text.split(phrase).join(' '), sentence);
    const found = NEGATION.exec(rest);
    if (found !== null)
      problems.push(`${where}: "${sentence.slice(0, 90)}" says "${found[0]}" outside its claim`);
  }
  return problems;
}

/** The sentences of `text` that `shape` matches. */
const sentencesWith = (text: string, shape: RegExp): string[] =>
  sentencesOf(text).filter((sentence) =>
    new RegExp(shape.source, shape.flags.replace('g', '')).test(sentence),
  );

/** Shortfalls against the counts a checker must read: a sentence that drops out of its shape. */
function floorProblems<T extends object>(tally: T, floors: T): string[] {
  return Object.entries(floors).flatMap(([key, floor]) => {
    const read = (tally as Record<string, number>)[key] ?? 0;
    return read >= floor ? [] : [`read ${read} ${key} claims, floor ${floor}`];
  });
}

function scenarioSentences(scenario: Scenario): string[] {
  const label = 'label' in scenario.opponentRange ? [scenario.opponentRange.label] : [];
  return [
    scenario.question,
    scenario.facingAction,
    scenario.reasoning,
    ...scenario.assumptions,
    ...scenario.commonMistakes,
    ...label,
  ].flatMap(sentencesOf);
}

interface Spot {
  readonly hero: OracleCard[];
  readonly board: OracleCard[];
  readonly range: Combo[] | null;
}

function spotOf(scenario: Scenario): Spot {
  const heroSeat = scenario.seats.find((seat) => seat.isHero === true);
  assert.ok(heroSeat?.holeCards !== undefined, `${scenario.id} shows hero no cards`);
  const hero = cardsOf(heroSeat.holeCards);
  const board = cardsOf(scenario.board);
  const spec = scenario.opponentRange;
  const range =
    spec.kind === 'exact'
      ? [cardsOf(spec.cards) as unknown as Combo]
      : spec.kind === 'notation' && scenario.street !== 'preflop'
        ? expandRange(spec.notation, [...hero, ...board])
        : null;
  return { hero, board, range };
}

const RANK_WORDS: Readonly<Record<string, number>> = {
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  jack: 11,
  queen: 12,
  king: 13,
  ace: 14,
};

const ALL_CARDS: readonly OracleCard[] = Array.from({ length: 52 }, (_, card) => card);

test('the oracle reads hands the way the rules order them, and agrees with the engine on dealt hands', () => {
  const order = [
    'Ah Kd 9s 7c 3h 2d 4c',
    '9h 9d Ks 7c 3h 2d 4c',
    '9h 9d 7s 7c 3h 2d Kc',
    '9h 9d 9s 7c 3h 2d Kc',
    'Ah 2d 3s 4c 5h 9d Kc',
    '6h 2d 3s 4c 5h 9d Kc',
    'Ah 2h 7h 9h Jh 3d 4c',
    '9h 9d 9s 7c 7h 2d 4c',
    '9h 9d 9s 9c 7h 2d 4c',
    'Ah 2h 3h 4h 5h 9d Kc',
    'Th Jh Qh Kh Ah 9d 2c',
  ].map((hand) => bestScore(cardsOf(hand)));
  for (let index = 1; index < order.length; index += 1) {
    assert.ok((order[index] ?? 0) > (order[index - 1] ?? 0), `hand ${index} must beat hand ${index - 1}`);
  }
  assert.equal(categoryOfScore(order[4] ?? 0), CATEGORY.straight, 'the wheel is a straight');

  const next = mulberry32(1);
  const cases = 5000;
  let decisive = 0;
  for (let index = 0; index < cases; index += 1) {
    const deck = [...ALL_CARDS];
    for (let k = 51; k > 0; k -= 1) {
      const j = Math.floor(next() * (k + 1));
      [deck[k], deck[j]] = [deck[j] ?? 0, deck[k] ?? 0];
    }
    const a = deck.slice(0, 7);
    const b = deck.slice(7, 14);
    const text = (cards: readonly OracleCard[]): string => cards.map(cardText).join('');
    const oracle = Math.sign(bestScore(a) - bestScore(b));
    const engine = Math.sign(evaluate(parseCards(text(a))) - evaluate(parseCards(text(b))));
    assert.equal(oracle, engine, `${text(a)} vs ${text(b)}`);
    if (oracle !== 0) decisive += 1;
  }
  assert.ok(decisive >= 4900, `only ${decisive} decisive comparisons in ${cases}`);
  console.log(`      property-tested (${cases} cases, seed 1): oracle and engine order every pair alike`);
});

test('the ICM oracle puts a stack with no chips behind every stack with chips, and never returns NaN', () => {
  assert.deepEqual(icmShares([100, 0], [70, 30]), [70, 30]);
  assert.deepEqual(icmShares([100, 0, 0], [50, 30, 20]), [50, 25, 25]);
  assert.deepEqual(icmShares([0, 0], [60, 40]), [50, 50]);
  const sum = (values: readonly number[]): number => values.reduce((total, one) => total + one, 0);
  const steps = [0, 10, 50, 200];
  const ladders = [[100], [70, 30], [50, 30, 20], [40, 30, 20, 10]];
  let withZero = 0;
  for (const players of [2, 3, 4]) {
    for (let code = 0; code < steps.length ** players; code += 1) {
      const stacks = Array.from(
        { length: players },
        (_, i) => steps[Math.floor(code / steps.length ** i) % steps.length] ?? 0,
      );
      const busted = stacks.filter((one) => one === 0).length;
      if (busted > 0) withZero += 1;
      for (const ladder of ladders) {
        const paid = ladder.slice(0, players);
        const shares = icmShares(stacks, paid);
        const at = `${stacks} at ${paid}`;
        assert.ok(shares.every(Number.isFinite), `${at}: ${shares}`);
        assert.ok(near(sum(shares), sum(paid)), `${at}: shares ${sum(shares)} of a ${sum(paid)} pool`);
        const bottom = Array.from({ length: busted }, (_, k) => paid[players - busted + k] ?? 0);
        for (const [seat, stack] of stacks.entries()) {
          if (stack === 0 && busted < players) assert.ok(near(shares[seat] ?? 0, sum(bottom) / busted), at);
        }
      }
    }
  }
  assert.ok(withZero >= 100, `${withZero} stack lists hold a zero stack`);
  console.log(
    `      proved (exhaustive over ${steps.length}^2..4 stack lists from ${steps}, ${withZero} with a zero)`,
  );
});

function quizStructureProblems(bundle: Bundle): string[] {
  const problems: string[] = [];
  const scenarioIds = new Set(bundle.scenarios.map((one) => one.id));
  const seen = new Set<string>();
  for (const quiz of bundle.quizzes) {
    for (const question of quiz.questions) {
      const where = `${quiz.id}/${question.id}`;
      if (seen.has(question.id)) problems.push(`${where}: question id used twice`);
      seen.add(question.id);
      if (question.kind === 'multipleChoice') {
        const { options, correctIndex } = question;
        if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex >= options.length) {
          problems.push(`${where}: correctIndex ${correctIndex} names no option of ${options.length}`);
        }
        const normal = options.map((option) => option.trim().toLowerCase());
        if (new Set(normal).size !== normal.length) {
          problems.push(`${where}: two options read the same, so "the" correct one is not unique`);
        }
        const notes = question.optionNotes;
        if (notes !== undefined) {
          if (notes.length !== options.length) {
            problems.push(`${where}: ${notes.length} notes for ${options.length} options`);
          }
          const marked = notes.flatMap((note, index) => (/^\s*correct\b/i.test(note) ? [index] : []));
          if (marked.length > 1) problems.push(`${where}: notes ${marked.join(', ')} each say Correct`);
          if (marked.length === 1 && marked[0] !== correctIndex) {
            problems.push(`${where}: the Correct note is at ${marked[0]}, the answer at ${correctIndex}`);
          }
        }
      } else if (question.kind === 'decision') {
        if (!scenarioIds.has(question.scenarioId)) {
          problems.push(`${where}: decision names scenario "${question.scenarioId}", which does not exist`);
        }
      }
    }
  }
  return problems;
}

test('every multiple-choice question has exactly one correct option and its notes line up', () => {
  const bundle = content();
  let read = 0;
  let noted = 0;
  for (const quiz of bundle.quizzes) {
    for (const question of quiz.questions) {
      read += 1;
      if (question.kind === 'multipleChoice' && question.optionNotes !== undefined) noted += 1;
    }
  }
  assert.deepEqual(quizStructureProblems(bundle), []);
  assert.ok(read >= 70 && noted >= 30, `read ${read} questions (${noted} with notes); a sweep of nothing`);

  const mutants: [string, (b: Mutable<Bundle>) => void, RegExp][] = [
    [
      'correctIndex past the end',
      (b) => mutateFirstChoice(b, (q) => (q.correctIndex = q.options.length)),
      /names no option/,
    ],
    [
      'a duplicated option',
      (b) => mutateFirstChoice(b, (q) => (q.options[1] = ` ${q.options[0]} `)),
      /read the same/,
    ],
    ['a dropped note', (b) => mutateFirstNoted(b, (q) => q.optionNotes?.pop()), /notes for/],
    [
      'the Correct note moved',
      (b) =>
        mutateFirstNoted(b, (q) => {
          const notes = q.optionNotes ?? [];
          const at = notes.findIndex((note) => /^\s*correct\b/i.test(note));
          const to = (at + 1) % notes.length;
          [notes[at], notes[to]] = [notes[to] ?? '', notes[at] ?? ''];
        }),
      /Correct note is at/,
    ],
    [
      'a decision on a missing scenario',
      (b) => mutateFirst(b, 'decision', (q) => (q.scenarioId = 'gone')),
      /does not exist/,
    ],
  ];
  for (const [name, mutate, expected] of mutants) {
    const copy = shipped();
    mutate(copy);
    const found = quizStructureProblems(copy);
    assert.ok(
      found.some((one) => expected.test(one)),
      `${name} was not reported: ${JSON.stringify(found)}`,
    );
  }
  console.log(
    `      proved (exhaustive over the bundled ${read} quiz questions); ${mutants.length} mutants caught`,
  );
});

type Question = Mutable<Bundle>['quizzes'][number]['questions'][number];
type QuestionOf<K extends Question['kind']> = Extract<Question, { kind: K }>;

function mutateFirst<K extends Question['kind']>(
  bundle: Mutable<Bundle>,
  kind: K,
  change: (question: QuestionOf<K>) => void,
): void {
  for (const quiz of bundle.quizzes) {
    for (const question of quiz.questions) {
      if (question.kind === kind) {
        change(question as QuestionOf<K>);
        return;
      }
    }
  }
  assert.fail(`no ${kind} question to mutate`);
}

const mutateFirstChoice = (b: Mutable<Bundle>, change: (q: QuestionOf<'multipleChoice'>) => void): void =>
  mutateFirst(b, 'multipleChoice', change);

function mutateFirstNoted(bundle: Mutable<Bundle>, change: (q: QuestionOf<'multipleChoice'>) => void): void {
  for (const quiz of bundle.quizzes) {
    for (const question of quiz.questions) {
      if (question.kind === 'multipleChoice' && question.optionNotes?.some((n) => /^\s*correct\b/i.test(n))) {
        change(question);
        return;
      }
    }
  }
  assert.fail('no question carries a Correct note');
}

function referenceProblems(bundle: Bundle): string[] {
  const problems: string[] = [];
  const owner = new Map<string, string>();
  for (const entry of bundle.glossary) {
    for (const id of [entry.id, ...(entry.aliases ?? [])]) {
      const before = owner.get(id);
      if (before !== undefined)
        problems.push(`glossary id "${id}" belongs to both "${before}" and "${entry.id}"`);
      owner.set(id, entry.id);
    }
  }
  const resolve = (where: string, id: string): void => {
    if (!owner.has(id)) problems.push(`${where} names glossary term "${id}", which no entry or alias holds`);
  };
  const lessonIds = new Set(bundle.lessons.map((one) => one.id));
  const quizIds = new Set(bundle.quizzes.map((one) => one.id));
  const scenarioIds = new Set(bundle.scenarios.map((one) => one.id));
  for (const lesson of bundle.lessons) {
    for (const id of lesson.glossaryTerms) resolve(`lesson ${lesson.id}`, id);
    for (const id of lesson.prerequisites) {
      if (!lessonIds.has(id)) problems.push(`lesson ${lesson.id} needs missing lesson "${id}"`);
    }
    if (lesson.quizId !== undefined && !quizIds.has(lesson.quizId)) {
      problems.push(`lesson ${lesson.id} names missing quiz "${lesson.quizId}"`);
    }
    for (const block of lesson.blocks) {
      if (block.kind === 'scenarioLink' && !scenarioIds.has(block.scenarioId)) {
        problems.push(`lesson ${lesson.id} links missing scenario "${block.scenarioId}"`);
      }
    }
  }
  for (const scenario of bundle.scenarios) {
    for (const id of scenario.glossaryTerms) resolve(`scenario ${scenario.id}`, id);
  }
  for (const entry of bundle.glossary) {
    for (const id of entry.seeAlso ?? []) resolve(`glossary ${entry.id} seeAlso`, id);
  }
  for (const quiz of bundle.quizzes) {
    if (quiz.lessonId !== undefined && !lessonIds.has(quiz.lessonId)) {
      problems.push(`quiz ${quiz.id} names missing lesson "${quiz.lessonId}"`);
    }
  }
  return problems;
}

test('every glossary id a lesson, scenario or entry names resolves to one entry or alias', () => {
  const bundle = content();
  const references =
    bundle.lessons.reduce((sum, one) => sum + one.glossaryTerms.length, 0) +
    bundle.scenarios.reduce((sum, one) => sum + one.glossaryTerms.length, 0) +
    bundle.glossary.reduce((sum, one) => sum + (one.seeAlso?.length ?? 0), 0);
  const aliases = bundle.glossary.reduce((sum, one) => sum + (one.aliases?.length ?? 0), 0);
  assert.deepEqual(referenceProblems(bundle), []);
  assert.ok(references >= 200 && aliases >= 1, `${references} references and ${aliases} aliases read`);

  const aliasHolder = bundle.glossary.find((one) => (one.aliases?.length ?? 0) > 0);
  assert.ok(aliasHolder?.aliases?.[0] !== undefined);
  const alias = aliasHolder.aliases[0];
  const viaAlias = shipped();
  viaAlias.lessons[0]?.glossaryTerms.push(alias);
  assert.deepEqual(referenceProblems(viaAlias), [], 'an alias is a valid reference');

  const mutants: [string, (b: Mutable<Bundle>) => void][] = [
    ['a lesson term no entry holds', (b) => b.lessons[0]?.glossaryTerms.push('no-such-term')],
    ['a scenario term no entry holds', (b) => b.scenarios[0]?.glossaryTerms.push('no-such-term')],
    ['an alias that shadows another id', (b) => b.glossary[0]?.aliases?.push(b.glossary[1]?.id ?? '')],
    [
      'an entry renamed out from under its references',
      (b) => {
        const entry = b.glossary.find((one) => one.id === 'pot-odds');
        assert.ok(entry !== undefined);
        entry.id = 'pot-odds-renamed';
      },
    ],
  ];
  for (const [name, mutate] of mutants) {
    const copy = shipped();
    if (copy.glossary[0] !== undefined) copy.glossary[0].aliases ??= [];
    mutate(copy);
    assert.notDeepEqual(referenceProblems(copy), [], `${name} was not reported`);
  }
  console.log(
    `      proved (exhaustive over the bundled ${references} glossary references, ${aliases} aliases)`,
  );
});

type Unit = QuestionOf<'numeric'>['unit'];

/** What each graded figure is measured in, stated from what the figure is. */
const FIELD_UNITS: Readonly<Record<string, Unit>> = {
  'potOdds.breakEvenEquity': 'percent',
  'potOdds.oddsRatio': 'ratio',
  'equity.heroEquity': 'percent',
  'outs.cleanCount': 'count',
  'ruleOf24.estimatePercent': 'percent',
  'callEv.ev': 'chips',
  'foldEquity.ev': 'chips',
  'spr.spr': 'ratio',
  'variance.probabilityOfLoss': 'percent',
  'variance.standardDeviationBb': 'bigBlinds',
  'riskOfRuin.probability': 'percent',
  'icm.chipLeaderShare': 'percent',
};

/** Words a prompt uses to name the unit it wants. A prompt may name none. */
const UNIT_WORDS: readonly [RegExp, Unit][] = [
  [/\bin big blinds\b/i, 'bigBlinds'],
  [/\bin chips\b/i, 'chips'],
  [/\bhow many to one\b/i, 'ratio'],
  [/\b(?:as a percentage|what percentage)\b/i, 'percent'],
  [/\bhow many of the remaining cards\b/i, 'count'],
];

/** Hero wins outright on how many unseen river cards. Clean, with one card to come, means winning. */
function riverWinners(hero: readonly OracleCard[], board: readonly OracleCard[], villain: Combo): number {
  const dead = [...hero, ...board, ...villain];
  let wins = 0;
  for (const card of ALL_CARDS) {
    if (dead.includes(card)) continue;
    if (bestScore([...hero, ...board, card]) > bestScore([...villain, ...board, card])) wins += 1;
  }
  return wins;
}

/** The graded figure, in the unit the learner types, from first principles. */
function oracleAnswer(calc: LiveCalculation, field: string): number {
  switch (`${calc.kind}.${field}`) {
    case 'potOdds.breakEvenEquity':
      if (calc.kind === 'potOdds') return (100 * calc.toCall) / (calc.pot + calc.toCall);
      break;
    case 'potOdds.oddsRatio':
      if (calc.kind === 'potOdds') return calc.pot / calc.toCall;
      break;
    case 'equity.heroEquity':
      if (calc.kind === 'equity') {
        const hero = cardsOf(calc.heroCards);
        const board = cardsOf(calc.board ?? '');
        assert.equal(calc.opponents.length, 1, 'the oracle prices one known opponent');
        return 100 * exactEquity(hero, board, [cardsOf(calc.opponents[0] ?? '') as unknown as Combo]).equity;
      }
      break;
    case 'outs.cleanCount':
      if (calc.kind === 'outs') {
        const board = cardsOf(calc.board);
        assert.equal(board.length, 4, 'the oracle counts outs with one card to come');
        return riverWinners(cardsOf(calc.heroCards), board, cardsOf(calc.opponentCards) as unknown as Combo);
      }
      break;
    case 'ruleOf24.estimatePercent':
      if (calc.kind === 'ruleOf24') return calc.outs * (calc.cardsToCome === 2 ? 4 : 2);
      break;
    case 'callEv.ev':
      if (calc.kind === 'callEv') return calc.equity * (calc.pot + calc.toCall) - calc.toCall;
      break;
    case 'foldEquity.ev':
      if (calc.kind === 'foldEquity') {
        const called = calc.equityWhenCalled * (calc.pot + 2 * calc.betSize) - calc.betSize;
        return calc.foldProbability * calc.pot + (1 - calc.foldProbability) * called;
      }
      break;
    case 'spr.spr':
      if (calc.kind === 'spr') return calc.effectiveStack / calc.pot;
      break;
    case 'variance.probabilityOfLoss':
      if (calc.kind === 'variance') {
        const { mean, deviation } = sampleSpread(calc);
        return 100 * normalBelow(-mean / deviation);
      }
      break;
    case 'variance.standardDeviationBb':
      if (calc.kind === 'variance') return sampleSpread(calc).deviation;
      break;
    case 'riskOfRuin.probability':
      if (calc.kind === 'riskOfRuin') return 100 * ruinForever(calc);
      break;
    case 'icm.chipLeaderShare':
      if (calc.kind === 'icm') {
        const shares = icmShares(calc.stacks, calc.payouts);
        const leader = calc.stacks.indexOf(Math.max(...calc.stacks));
        return (100 * (shares[leader] ?? 0)) / calc.payouts.reduce((sum, one) => sum + one, 0);
      }
      break;
  }
  throw new Error(`no oracle for ${calc.kind}.${field}`);
}

/** The same figure from `@prl/poker-math`, so the library is held to the oracle too. */
function libraryAnswer(calc: LiveCalculation, field: string): number {
  switch (calc.kind) {
    case 'potOdds': {
      const odds = potOdds(calc.pot, calc.toCall);
      return field === 'oddsRatio' ? (odds.oddsRatio ?? Number.NaN) : 100 * odds.breakEvenEquity;
    }
    case 'equity': {
      const result = equity(
        {
          players: [
            { label: 'you', range: exactRange(parseCards(calc.heroCards)) },
            { label: 'them', range: exactRange(parseCards(calc.opponents[0] ?? '')) },
          ],
          board: parseCards(calc.board ?? ''),
        },
        { samples: 40_000, seed: 1 },
      );
      return 100 * (result.players[0]?.equity ?? Number.NaN);
    }
    case 'outs':
      return computeOuts({
        heroCards: parseCards(calc.heroCards),
        board: parseCards(calc.board),
        opponent: exactRange(parseCards(calc.opponentCards)),
      }).cleanCount;
    case 'ruleOf24':
      return ruleOf24(calc.outs, calc.cardsToCome).estimatePercent;
    case 'callEv':
      return evOfCall(calc).ev;
    case 'foldEquity':
      return evOfBet(calc).ev;
    case 'spr':
      return stackToPotRatio(calc.effectiveStack, calc.pot).spr;
    case 'variance': {
      const projection = projectResults(calc);
      return field === 'standardDeviationBb'
        ? projection.standardDeviationBb
        : 100 * projection.probabilityOfLoss;
    }
    case 'riskOfRuin':
      return 100 * riskOfRuin(calc).probability;
    case 'icm': {
      const result = icmEquity(calc.stacks, calc.payouts);
      const leader = calc.stacks.indexOf(Math.max(...calc.stacks));
      return (100 * (result.equities[leader] ?? 0)) / result.totalPrizePool;
    }
  }
}

function numericAnswerProblems(bundle: Bundle): { problems: string[]; graded: number; named: number } {
  const problems: string[] = [];
  let graded = 0;
  let named = 0;
  for (const quiz of bundle.quizzes) {
    for (const question of quiz.questions) {
      if (question.kind !== 'numeric') continue;
      graded += 1;
      const where = question.id;
      const key = `${question.calculation.kind}.${question.field}`;
      const unit = FIELD_UNITS[key];
      if (unit === undefined) {
        problems.push(`${where}: ${key} is a figure this check does not know the unit of`);
        continue;
      }
      if (question.unit !== unit)
        problems.push(`${where}: ${key} is in ${unit}, but the question says ${question.unit}`);
      const asked = UNIT_WORDS.filter(([pattern]) => pattern.test(question.prompt)).map(([, word]) => word);
      if (asked.length > 0) named += 1;
      for (const word of asked) {
        if (word !== question.unit)
          problems.push(`${where}: the prompt asks in ${word}, the grade is in ${question.unit}`);
      }

      const truth = oracleAnswer(question.calculation, question.field);
      const library = libraryAnswer(question.calculation, question.field);
      if (Math.abs(truth - library) > 1e-6 * Math.max(1, Math.abs(truth))) {
        problems.push(`${where}: the library computes ${library}, the oracle ${truth}`);
      }
      const band = { value: truth, tolerance: question.tolerance };
      for (const edge of [truth - question.tolerance, truth + question.tolerance]) {
        if (!withinTolerance(edge, band))
          problems.push(`${where}: ${edge} sits on the band's edge and is refused`);
      }
      const beyond = question.tolerance * 1.01 + 1e-6 * Math.max(1, Math.abs(truth));
      for (const outside of [truth - beyond, truth + beyond]) {
        if (withinTolerance(outside, band))
          problems.push(`${where}: ${outside} is outside the band and accepted`);
      }
      // A learner who types the fraction for a percent, or the percent for a fraction, is marked wrong.
      if (question.unit === 'percent' && withinTolerance(truth / 100, band) && Math.abs(truth) > 1) {
        problems.push(`${where}: the fraction ${truth / 100} is accepted for ${truth}%`);
      }
    }
  }
  return { problems, graded, named };
}

test('every numeric quiz answer is the figure the oracle computes, in its unit, inside an inclusive band', () => {
  const { problems, graded, named } = numericAnswerProblems(content());
  assert.deepEqual(problems, []);
  assert.ok(graded >= 25 && named >= 6, `${graded} numeric questions graded, ${named} naming a unit`);

  const mutants: [string, (b: Mutable<Bundle>) => void, RegExp][] = [
    [
      '0408e710d1b4: variance-q3 graded in chips',
      (b) => questionIn(b, 'variance-q3', (q) => (q.unit = 'chips')),
      /is in bigBlinds, but the question says chips/,
    ],
    [
      'a percent question graded as a ratio',
      (b) => questionIn(b, 'pot-odds-q2', (q) => (q.unit = 'ratio')),
      /is in percent, but the question says ratio/,
    ],
    [
      'a prompt naming chips over a big-blind grade',
      (b) => questionIn(b, 'variance-q3', (q) => (q.prompt = `${q.prompt} Answer in chips.`)),
      /the prompt asks in chips/,
    ],
    [
      'a tolerance of a hundred points on a percent',
      (b) => questionIn(b, 'pot-odds-q2', (q) => (q.tolerance = 100)),
      /the fraction .* is accepted/,
    ],
  ];
  for (const [name, mutate, expected] of mutants) {
    const copy = shipped();
    mutate(copy);
    const found = numericAnswerProblems(copy).problems;
    assert.ok(
      found.some((one) => expected.test(one)),
      `${name} was not reported: ${JSON.stringify(found)}`,
    );
  }
  console.log(
    `      proved (exhaustive over the bundled ${graded} numeric quiz questions and both band edges)`,
  );
});

function questionIn(bundle: Mutable<Bundle>, id: string, change: (q: QuestionOf<'numeric'>) => void): void {
  for (const quiz of bundle.quizzes) {
    for (const question of quiz.questions) {
      if (question.id === id && question.kind === 'numeric') {
        change(question);
        return;
      }
    }
  }
  assert.fail(`no numeric question "${id}"`);
}

function allCalculations(bundle: Bundle): { where: string; calc: LiveCalculation }[] {
  const out: { where: string; calc: LiveCalculation }[] = [];
  for (const lesson of bundle.lessons) {
    lesson.blocks.forEach((block, index) => {
      if (block.kind === 'liveCalculation')
        out.push({ where: `${lesson.id}[${index}]`, calc: block.calculation });
    });
  }
  for (const quiz of bundle.quizzes) {
    for (const question of quiz.questions) {
      if (question.kind === 'numeric') out.push({ where: question.id, calc: question.calculation });
    }
  }
  return out;
}

const isOneHolding = (text: string | undefined): boolean => {
  if (text === undefined) return false;
  try {
    return cardsOf(text).length === 2;
  } catch {
    return false;
  }
};

function holdingProblems(bundle: Bundle): string[] {
  const problems: string[] = [];
  for (const { where, calc } of allCalculations(bundle)) {
    if (calc.kind === 'outs' && !isOneHolding(calc.opponentCards)) {
      problems.push(
        `${where}: an outs count needs the opponent's exact two cards, got ${calc.opponentCards}`,
      );
    }
    if (calc.kind === 'equity') {
      if (calc.opponents.length === 0) problems.push(`${where}: an equity with nobody to beat`);
      for (const opponent of calc.opponents) {
        if (!isOneHolding(opponent))
          problems.push(`${where}: equity opponent "${opponent}" is not two cards`);
      }
    }
    if (calc.kind === 'outs' || calc.kind === 'equity') {
      const named = [
        calc.heroCards,
        calc.board ?? '',
        ...(calc.kind === 'outs' ? [calc.opponentCards ?? ''] : calc.opponents),
      ];
      try {
        cardsOf(named.join(' '));
      } catch (error) {
        problems.push(`${where}: ${(error as Error).message}`);
      }
    }
  }
  return problems;
}

test('every outs and equity calculation names exactly two opponent cards, and no card twice', () => {
  const bundle = content();
  const swept = allCalculations(bundle).filter(({ calc }) => calc.kind === 'outs' || calc.kind === 'equity');
  assert.deepEqual(holdingProblems(bundle), []);
  assert.ok(swept.length >= 14, `${swept.length} outs and equity calculations read`);
  const mutants: [string, (b: Mutable<Bundle>) => void][] = [
    [
      '3c48f0e7f470: an outs count without opponent cards',
      (b) => firstCalc(b, 'outs', (c) => Reflect.deleteProperty(c, 'opponentCards')),
    ],
    [
      '60f7965f7ef7: an equity opponent given as a range',
      (b) => firstCalc(b, 'equity', (c) => (c.opponents = ['AA, KK'])),
    ],
    ['an equity opponent given as top:NN', (b) => firstCalc(b, 'equity', (c) => (c.opponents = ['top:10']))],
    ['an opponent holding hero’s card', (b) => firstCalc(b, 'equity', (c) => (c.opponents = [c.heroCards]))],
  ];
  for (const [name, mutate] of mutants) {
    const copy = shipped();
    mutate(copy);
    assert.notDeepEqual(holdingProblems(copy), [], `${name} was not reported`);
  }
  console.log(`      proved (exhaustive over the bundled ${swept.length} outs and equity calculations)`);
});

function firstCalc<K extends LiveCalculation['kind']>(
  bundle: Mutable<Bundle>,
  kind: K,
  change: (calc: Mutable<Extract<LiveCalculation, { kind: K }>>) => void,
): void {
  for (const lesson of bundle.lessons) {
    for (const block of lesson.blocks) {
      if (block.kind === 'liveCalculation' && block.calculation.kind === kind) {
        change(block.calculation as Mutable<Extract<LiveCalculation, { kind: K }>>);
        return;
      }
    }
  }
  assert.fail(`no ${kind} calculation in a lesson`);
}

/**
 * The pot hero can win, from the rules: everything from earlier streets, hero's own chips, and from
 * each other seat no more than hero will have put in this street once the call is made.
 */
function priceOf(scenario: Scenario): { call: number; contestable: number } {
  const heroSeat = scenario.seats.find((seat) => seat.isHero === true);
  assert.ok(heroSeat !== undefined);
  const committed = scenario.committedThisStreet ?? {};
  const heroIn = committed[heroSeat.seat] ?? 0;
  const call = Math.min(scenario.toCall, heroSeat.stack);
  let contestable = scenario.potBeforeStreet + heroIn;
  for (const seat of scenario.seats) {
    if (seat.isHero !== true) contestable += Math.min(committed[seat.seat] ?? 0, heroIn + call);
  }
  return { call, contestable };
}

const cleanCache = new Map<string, number>();

/** Clean outs: unseen cards after which hero holds at least 90% of the pot. */
function cleanOuts(spot: Spot): number {
  const key = [spot.hero, spot.board, spot.range?.[0]].join('|');
  const known = cleanCache.get(key);
  if (known !== undefined) return known;
  const counted = countCleanOuts(spot);
  cleanCache.set(key, counted);
  return counted;
}

function countCleanOuts(spot: Spot): number {
  assert.ok(spot.range !== null && spot.range.length === 1, 'clean outs are counted against one holding');
  const villain = spot.range[0] as Combo;
  let clean = 0;
  for (const card of ALL_CARDS) {
    if ([...spot.hero, ...spot.board, ...villain].includes(card)) continue;
    const after = [...spot.board, card];
    const share =
      after.length === 5
        ? bestScore([...spot.hero, ...after]) > bestScore([...villain, ...after])
          ? 1
          : 0
        : exactEquity(spot.hero, after, [villain]).equity;
    if (share >= 0.9) clean += 1;
  }
  return clean;
}

const PREFLOP_NOT_ENUMERATED = 'preflop spots, which need C(48,5) runouts per combo';

/** Equity, price and outs per scenario, computed once: the mutants below change claims, not cards. */
const spotCache = new Map<string, number>();

function verdictProblems(bundle: Bundle): {
  problems: string[];
  checked: number;
  claims: number;
  skipped: string[];
} {
  const problems: string[] = [];
  let checked = 0;
  let claims = 0;
  const skipped: string[] = [];
  for (const scenario of bundle.scenarios) {
    const spot = spotOf(scenario);
    if (spot.range === null) {
      skipped.push(scenario.id);
      continue;
    }
    checked += 1;
    const key = `${scenario.seats.find((seat) => seat.isHero === true)?.holeCards}|${scenario.board}|${JSON.stringify(scenario.opponentRange)}`;
    const share = spotCache.get(key) ?? exactEquity(spot.hero, spot.board, spot.range).equity;
    spotCache.set(key, share);
    const { call, contestable } = priceOf(scenario);
    const breakEven = call / (contestable + call);
    const callEv = scenario.toCall === 0 ? 0 : share * (contestable + call) - call;
    for (const claim of scenario.expectedInsight) {
      claims += 1;
      const where = `${scenario.id} ${claim.kind}`;
      if (claim.kind === 'equityExceedsBreakEven' && !(share > breakEven)) {
        problems.push(`${where}: equity ${share} does not exceed break-even ${breakEven}`);
      } else if (claim.kind === 'breakEvenExceedsEquity' && !(breakEven > share)) {
        problems.push(`${where}: break-even ${breakEven} does not exceed equity ${share}`);
      } else if (claim.kind === 'callEvSign') {
        const sign = callEv > 0.01 ? 'positive' : callEv < -0.01 ? 'negative' : 'breakEven';
        if (sign !== claim.expect)
          problems.push(`${where}: EV ${callEv} is ${sign}, the claim says ${claim.expect}`);
      } else if (claim.kind === 'cleanOutsEquals') {
        const counted = cleanOuts(spot);
        if (counted !== claim.outs)
          problems.push(`${where}: ${counted} clean outs, the claim says ${claim.outs}`);
      } else if (
        !['equityExceedsBreakEven', 'breakEvenExceedsEquity', 'callEvSign', 'cleanOutsEquals'].includes(
          claim.kind,
        )
      ) {
        problems.push(`${where}: no oracle for this claim kind`);
      }
    }
  }
  return { problems, checked, claims, skipped };
}

test('every postflop scenario verdict holds by exact enumeration with the oracle', () => {
  const { problems, checked, claims, skipped } = verdictProblems(content());
  assert.deepEqual(problems, []);
  assert.ok(checked >= 28 && claims >= 60, `${checked} scenarios, ${claims} claims checked`);
  assert.ok(skipped.length <= 6, `${skipped.length} scenarios not enumerated: ${skipped.join(', ')}`);

  const mutants: [string, (b: Mutable<Bundle>) => void, RegExp][] = [
    [
      'a call EV sign flipped',
      (b) => {
        const claim = scenarioIn(b, 'rk-low-spr-commit-top-pair').expectedInsight.find(
          (c) => c.kind === 'callEvSign',
        );
        if (claim?.kind === 'callEvSign') claim.expect = 'negative';
      },
      /is positive, the claim says negative/,
    ],
    [
      'a clean-out count off by one',
      (b) => {
        const claim = scenarioIn(b, 'fl-gutshot-facing-turn-bet').expectedInsight.find(
          (c) => c.kind === 'cleanOutsEquals',
        );
        if (claim?.kind === 'cleanOutsEquals') claim.outs += 1;
      },
      /clean outs, the claim says/,
    ],
    [
      'a price raised until the call stops paying',
      (b) => {
        const scenario = scenarioIn(b, 'eq-flush-draw-turn-small-bet');
        scenario.toCall = 240;
        scenario.committedThisStreet = { 5: 240 };
      },
      /does not exceed break-even/,
    ],
  ];
  for (const [name, mutate, expected] of mutants) {
    const copy = shipped();
    mutate(copy);
    const found = verdictProblems(copy).problems;
    assert.ok(
      found.some((one) => expected.test(one)),
      `${name} was not reported: ${JSON.stringify(found)}`,
    );
  }
  console.log(
    `      proved (exhaustive over the bundled postflop scenarios: ${checked}, ${claims} claims); ` +
      `not covered: ${skipped.length} ${PREFLOP_NOT_ENUMERATED} (${skipped.join(', ')})`,
  );
});

const RANK_WORD = Object.keys(RANK_WORDS).join('|');
const RIVER_SUBJECT = new RegExp(
  `\\b(?:(?:a|an) (${RANK_WORD})(?: or (?:a|an) (${RANK_WORD}))?(?: on the river)?|either one) beats `,
  'gi',
);
const PAIR_TOKEN = /\b([2-9TJQKA])\1\b/g;
const CLASS_TOKEN = /^[2-9TJQKA]{2}[so]?$/;

const scoreWith = (combo: readonly OracleCard[], board: readonly OracleCard[]): number =>
  bestScore([...combo, ...board]);

const isPocketPair = (combo: Combo): boolean => rankOf(combo[0]) === rankOf(combo[1]);

/** Members of a group a sentence names, resolved against this board. `river` is the card that landed. */
function groupMembers(
  item: string,
  spot: Spot,
  river: OracleCard | null,
): ((combo: Combo) => boolean) | null {
  const text = item.replace(/^(?:and |the )+/, '').trim();
  const topBoard = Math.max(...spot.board.map(rankOf));
  const onBoard = new Set(spot.board.map(rankOf));
  if (CLASS_TOKEN.test(text)) return (combo) => namesClass(text, combo);
  if (/^hands with nothing$/.test(text)) {
    return (combo) => categoryOfScore(scoreWith(combo, spot.board)) === CATEGORY.highCard;
  }
  const underpairs = /^(?:small pairs|pairs underneath|underpairs)\b(.*)$/.exec(text);
  if (underpairs !== null) {
    const unpairedByRiver = /does not itself pair/.test(underpairs[1] ?? '');
    const missed = /missed this board/.test(underpairs[1] ?? '');
    return (combo) =>
      isPocketPair(combo) &&
      rankOf(combo[0]) < topBoard &&
      !(missed && onBoard.has(rankOf(combo[0]))) &&
      !(unpairedByRiver && river !== null && rankOf(river) === rankOf(combo[0]));
  }
  return null;
}

/** "AK" names both AKs and AKo; "AKs", "AKo" and a pair name only themselves. */
function namesClass(token: string, combo: Combo): boolean {
  const own = classOfCombo(combo);
  return own === token || (token.length === 2 && own.slice(0, 2) === token);
}

function splitItems(group: string): string[] {
  return group
    .replace(/[.;]$/, '')
    .split(/,\s*(?:and\s+|or\s+)?|\s+and\s+|\s+or\s+/)
    .map((one) => one.trim())
    .filter((one) => one !== '');
}

interface ReadingTally {
  river: number;
  denial: number;
  quantified: number;
  share: number;
  sets: number;
}

/** What the bundle holds today; content is fixed, so one sentence falling out of its shape is a shortfall. */
const READING_FLOORS: ReadingTally = { river: 6, denial: 3, quantified: 1, share: 1, sets: 8 };

/** Negations that are part of a read claim: the denial, the share question, the counterexample, the set. */
const READING_OWNED = [
  /^It does not beat\b/,
  /\bdoes not contain\b/,
  /\bthough not all of them\b/,
  /, not an underpair\b/,
  /\byou did not pay for\b/,
  /^With no flush or straight to worry about\b/,
  /\bwhere the shallow version did not\b/,
];

/**
 * Hand-reading sentences of five shapes, each re-derived on the scenario's own board and range:
 * "a queen on the river beats X", "it does not beat X", "loses to any ace and beats any/most
 * unpaired hands without one", "what share of this range does not contain ...", and "XX ... which
 * are sets". Sentences of any other shape are not read; the tally is how many were.
 */
function handReadingProblems(bundle: Bundle): { problems: string[]; tally: ReadingTally } {
  const problems: string[] = [];
  const tally: ReadingTally = { river: 0, denial: 0, quantified: 0, share: 0, sets: 0 };
  const read: ReadSentence[] = [];
  for (const scenario of bundle.scenarios) {
    const spot = spotOf(scenario);
    if (spot.range === null || spot.board.length < 3) continue;
    const range = spot.range;
    const hero = spot.hero;
    let lastRivers: number[] = [];
    for (const sentence of scenarioSentences(scenario)) {
      const where = `${scenario.id}: "${sentence.slice(0, 90)}"`;
      const before = Object.values(tally).reduce((sum, one) => sum + one, 0);
      const noteIfRead = (): void => {
        if (Object.values(tally).reduce((sum, one) => sum + one, 0) > before)
          read.push({ where: scenario.id, sentence });
      };

      const subjects = [...sentence.matchAll(RIVER_SUBJECT)];
      if (subjects.length > 0 && spot.board.length === 4) {
        let ranks: number[] = [];
        subjects.forEach((subject, index) => {
          const named = [subject[1], subject[2]].flatMap((word) =>
            word === undefined ? [] : [RANK_WORDS[word.toLowerCase()] ?? 0],
          );
          const clauseRanks = named.length > 0 ? named : ranks;
          ranks = [...new Set([...ranks, ...named])];
          const end = subjects[index + 1]?.index ?? sentence.length;
          const group = sentence
            .slice((subject.index ?? 0) + subject[0].length, end)
            .replace(/,?\s*(?:and)?\s*$/, '');
          for (const item of splitItems(group)) {
            tally.river += 1;
            let members = 0;
            for (const card of ALL_CARDS) {
              if (!clauseRanks.includes(rankOf(card)) || [...hero, ...spot.board].includes(card)) continue;
              const member = groupMembers(item, spot, card);
              if (member === null) {
                problems.push(`${where}: cannot read the group "${item}"`);
                return;
              }
              const board = [...spot.board, card];
              const mine = scoreWith(hero, board);
              for (const combo of range) {
                if (combo.includes(card) || !member(combo)) continue;
                members += 1;
                if (!(mine > scoreWith(combo, board))) {
                  problems.push(
                    `${where}: on a ${cardText(card)} river hero does not beat ${classOfCombo(combo)} ("${item}")`,
                  );
                  return;
                }
              }
            }
            if (members === 0) problems.push(`${where}: "${item}" names nothing in this range`);
          }
        });
        lastRivers = ranks;
        noteIfRead();
        continue;
      }

      const denial = /^It does not beat ((?:[2-9TJQKA]{2}[so]?(?:,\s*|\s+or\s+|\s+and\s+)?)+)/.exec(sentence);
      if (denial !== null && lastRivers.length > 0) {
        for (const item of splitItems(denial[1] ?? '')) {
          tally.denial += 1;
          if (!range.some((combo) => namesClass(item, combo))) {
            problems.push(`${where}: "${item}" names nothing in this range`);
          }
          for (const card of ALL_CARDS) {
            if (!lastRivers.includes(rankOf(card)) || [...hero, ...spot.board].includes(card)) continue;
            const board = [...spot.board, card];
            const mine = scoreWith(hero, board);
            for (const combo of range) {
              if (combo.includes(card) || !namesClass(item, combo)) continue;
              if (mine > scoreWith(combo, board)) {
                problems.push(`${where}: on a ${cardText(card)} river hero does beat ${classOfCombo(combo)}`);
              }
            }
          }
        }
      }

      const mine = scoreWith(hero, spot.board);
      const anyRank = /loses to any (\w+)/.exec(sentence);
      if (anyRank !== null && RANK_WORDS[anyRank[1] ?? ''] !== undefined) {
        tally.quantified += 1;
        const rank = RANK_WORDS[anyRank[1] ?? ''] ?? 0;
        for (const combo of range) {
          if (combo.some((card) => rankOf(card) === rank) && !(mine < scoreWith(combo, spot.board))) {
            problems.push(`${where}: ${classOfCombo(combo)} holds that rank and does not beat hero`);
          }
        }
        const unpaired = /beats (any|most) unpaired hands? without one/.exec(sentence);
        if (unpaired !== null) {
          const pool = range.filter(
            (combo) => !isPocketPair(combo) && !combo.some((card) => rankOf(card) === rank),
          );
          const beaten = pool.filter((combo) => mine > scoreWith(combo, spot.board));
          if (unpaired[1] === 'any' && beaten.length !== pool.length) {
            const counter = pool.find((combo) => !beaten.includes(combo));
            problems.push(
              `${where}: "any" is false, ${counter === undefined ? '?' : classOfCombo(counter)} is not beaten`,
            );
          }
          if (unpaired[1] === 'most' && !(beaten.length * 2 > pool.length)) {
            problems.push(`${where}: "most" is false, ${beaten.length} of ${pool.length}`);
          }
          const counter = /not all of them, since a hand like (\w+) .*?outkicks you/.exec(sentence);
          if (counter !== null) {
            const named = pool.filter((combo) => classOfCombo(combo) === counter[1]);
            if (named.length === 0 || named.every((combo) => mine > scoreWith(combo, spot.board))) {
              problems.push(`${where}: ${counter[1]} is offered as a counterexample and is not one`);
            }
          }
        }
      }

      const share = /what share of this (?:opponent's )?(?:betting )?range does not contain (.+?)\?/i.exec(
        sentence,
      );
      if (share !== null) {
        tally.share += 1;
        const heroPair = hero.map(rankOf).find((rank) => spot.board.some((card) => rankOf(card) === rank));
        const features = splitItems(share[1] ?? '').map((feature): ((combo: Combo) => boolean) | null => {
          if (
            /^an? (\w+)$/.test(feature) &&
            RANK_WORDS[/^an? (\w+)$/.exec(feature)?.[1] ?? ''] !== undefined
          ) {
            const rank = RANK_WORDS[/^an? (\w+)$/.exec(feature)?.[1] ?? ''] ?? 0;
            return (combo) => combo.some((card) => rankOf(card) === rank);
          }
          if (feature === 'a bigger pair' && heroPair !== undefined) {
            return (combo) => isPocketPair(combo) && rankOf(combo[0]) > heroPair;
          }
          if (feature === 'a set') {
            return (combo) => isPocketPair(combo) && spot.board.some((b) => rankOf(b) === rankOf(combo[0]));
          }
          const sideCard = /^an? (\w+) with a better side card$/.exec(feature);
          if (sideCard !== null && heroPair !== undefined && RANK_WORDS[sideCard[1] ?? ''] === heroPair) {
            const heroSide = Math.max(...hero.map(rankOf).filter((rank) => rank !== heroPair));
            return (combo) =>
              !isPocketPair(combo) &&
              combo.some((card) => rankOf(card) === heroPair) &&
              combo.some((card) => rankOf(card) !== heroPair && rankOf(card) > heroSide);
          }
          const bigger = /^a pair bigger than (\w+?)s$/.exec(feature);
          if (bigger !== null && RANK_WORDS[bigger[1] ?? ''] !== undefined) {
            return (combo) => isPocketPair(combo) && rankOf(combo[0]) > (RANK_WORDS[bigger[1] ?? ''] ?? 0);
          }
          return null;
        });
        if (features.some((one) => one === null))
          problems.push(`${where}: cannot read every feature in "${share[1]}"`);
        else {
          for (const combo of range) {
            const without = features.every((feature) => feature?.(combo) === false);
            const beaten = mine > scoreWith(combo, spot.board);
            if (without !== beaten) {
              problems.push(
                `${where}: ${classOfCombo(combo)} is ${without ? 'counted as beaten' : 'excluded'} but hero ${beaten ? 'beats' : 'does not beat'} it`,
              );
            }
          }
        }
      }

      for (const match of sentence.matchAll(
        /((?:\b([2-9TJQKA])\2\b(?:,\s*|\s+or\s+|\s+and\s+)?)+)(?:,\s*which are sets|\s*—\s*sets|\s+here is a set)/g,
      )) {
        for (const pair of (match[1] ?? '').matchAll(PAIR_TOKEN)) {
          tally.sets += 1;
          const rank = rankFromChar(pair[1] ?? '');
          if (!spot.board.some((card) => rankOf(card) === rank)) {
            problems.push(`${where}: ${pair[0]} is called a set, and no ${pair[1]} is on ${scenario.board}`);
          }
        }
      }
      noteIfRead();
    }
  }
  problems.push(...negationProblems(read, READING_OWNED), ...floorProblems(tally, READING_FLOORS));
  return { problems, tally };
}

test('every hand-reading sentence of a read shape is true of the board and range it describes', () => {
  const { problems, tally } = handReadingProblems(content());
  assert.deepEqual(problems, []);

  const append = (id: string, field: 'reasoning', text: string) => (b: Mutable<Bundle>) => {
    const scenario = scenarioIn(b, id);
    scenario[field] = `${scenario[field]} ${text}`;
  };
  const mutants: [string, (b: Mutable<Bundle>) => void, RegExp][] = [
    [
      'b85db62cec22 shape: the small pairs include the sets',
      append(
        'eq-flush-draw-turn-small-bet',
        'reasoning',
        'A queen or a jack on the river beats the small pairs and the hands with nothing.',
      ),
      /does not beat 77|does not beat 33|does not beat 22/,
    ],
    [
      'b85db62cec22 shape: any unpaired hand without an ace',
      append(
        'eq-second-pair-vs-wide-range',
        'reasoning',
        'You hold second pair, which loses to any ace and beats any unpaired hand without one.',
      ),
      /"any" is false/,
    ],
    [
      'b85db62cec22 shape: a share question that counts a set as beaten',
      append(
        'eq-second-pair-vs-wide-range',
        'reasoning',
        'What share of this range does not contain an ace or a pair bigger than nines?',
      ),
      /counted as beaten/,
    ],
    [
      'an underpair called a set',
      append('rk-high-spr-same-top-pair', 'reasoning', 'It holds 88 and 22, which are sets on this board.'),
      /22 is called a set/,
    ],
    [
      'a river that does not beat what it is said to',
      append('eq-flush-draw-turn-small-bet', 'reasoning', 'A jack on the river beats QQ.'),
      /does not beat QQ/,
    ],
    [
      'an unsuffixed class that is not beaten',
      append('eq-flush-draw-turn-small-bet', 'reasoning', 'A queen on the river beats AK.'),
      /does not beat AK/,
    ],
    [
      'a class the range does not hold',
      append('eq-flush-draw-turn-small-bet', 'reasoning', 'A queen on the river beats 54s.'),
      /names nothing in this range/,
    ],
    [
      'a river group negated',
      rewriteOnce('a jack beats TT', 'a jack does not beat TT'),
      /says "not" outside its claim/,
    ],
    [
      'the denial turned round',
      rewriteOnce('It does not beat 77', 'It does beat 77'),
      /read 0 denial claims/,
    ],
    [
      'the losing rank negated',
      rewriteOnce('loses to any ace', 'never loses to any ace'),
      /says "never" outside its claim/,
    ],
    [
      'the unpaired quantifier reversed',
      rewriteOnce('beats most unpaired', 'beats hardly any unpaired'),
      /says "hardly" outside its claim/,
    ],
    [
      'the share question turned round',
      rewriteOnce('does not contain an ace', 'does contain an ace'),
      /read 0 share claims/,
    ],
    [
      'a share question that leaves out the set',
      rewriteOnce('a bigger pair, a set, or a nine', 'a bigger pair, or a nine'),
      /33 is counted as beaten/,
    ],
    [
      'a share question that leaves out the better side card',
      rewriteOnce('a set, or a nine with a better side card?', 'or a set?'),
      /T9s is counted as beaten/,
    ],
    ['a set denied', rewriteOnce('33 here is a set', '33 here is not a set'), /read 7 sets claims/],
  ];
  for (const [name, mutate, expected] of mutants) {
    const copy = shipped();
    mutate(copy);
    const found = handReadingProblems(copy).problems;
    assert.ok(
      found.some((one) => expected.test(one)),
      `${name} was not reported: ${JSON.stringify(found)}`,
    );
  }
  console.log(
    `      proved (exhaustive over the bundled sentences of the five read shapes: ${JSON.stringify(tally)})`,
  );
});

/** Hero's hand on the board as it stands beats more of the range than beat it: the Coach's "ahead". */
function aheadNow(spot: Spot): boolean {
  const range = spot.range ?? [];
  const mine = evaluate([...spot.hero, ...spot.board]);
  const theirs = range.map((combo) => evaluate([combo[0], combo[1], ...spot.board]));
  return theirs.filter((score) => score < mine).length > theirs.filter((score) => score > mine).length;
}

function ruleOfThumbProblems(bundle: Bundle): { problems: string[]; promises: number; refusals: number } {
  const problems: string[] = [];
  let promises = 0;
  let refusals = 0;
  const read: ReadSentence[] = [];
  for (const scenario of bundle.scenarios) {
    const spot = spotOf(scenario);
    for (const sentence of scenarioSentences(scenario)) {
      const refuses = /\bdeclines to print\b|\brefuses to (?:print|show)\b/.test(sentence);
      const promises2 = /\bshow you both figures\b|\bside by side\b/.test(sentence) && !refuses;
      if (!refuses && !promises2) continue;
      read.push({ where: scenario.id, sentence });
      assert.ok(
        spot.range !== null && spot.board.length >= 3 && spot.board.length <= 4,
        `${scenario.id} cannot be priced`,
      );
      // By the hands on the board, not equity: jack high against aces is behind at 56% and gets a figure.
      const ahead = aheadNow(spot);
      const where = `${scenario.id}: "${sentence.slice(0, 80)}"`;
      if (refuses) {
        refusals += 1;
        if (!ahead) problems.push(`${where}: hero is not ahead on this board, so a figure would be printed`);
      } else {
        promises += 1;
        const clean = spot.range.length === 1 ? cleanOuts(spot) : 0;
        const multiplier = spot.board.length === 3 ? 4 : 2;
        if (ahead)
          problems.push(`${where}: hero is ahead on this board, so no rule-of-thumb figure is printed`);
        else if (clean === 0 || clean * multiplier > 100) {
          problems.push(`${where}: ${clean} clean outs give no printable estimate`);
        }
      }
    }
  }
  for (const lesson of bundle.lessons) {
    for (const block of lesson.blocks) {
      if (block.kind !== 'liveCalculation' || !/\bside by side\b/.test(block.caption)) continue;
      promises += 1;
      for (const sentence of sentencesWith(block.caption, /\bside by side\b/))
        read.push({ where: lesson.id, sentence });
      const calc = block.calculation;
      if (calc.kind !== 'ruleOf24' || calc.outs < 1 || calc.outs * (calc.cardsToCome === 2 ? 4 : 2) > 100) {
        problems.push(`${lesson.id}: a caption promises two figures its calculation cannot print`);
      }
    }
  }
  problems.push(
    ...negationProblems(read, []),
    ...floorProblems({ promises, refusals }, { promises: 1, refusals: 1 }),
  );
  return { problems, promises, refusals };
}

test('a rule-of-2-and-4 figure is promised only where hero is drawing, and refused only where hero is ahead', () => {
  const { problems, promises, refusals } = ruleOfThumbProblems(content());
  assert.deepEqual(problems, []);
  const mutants: [string, (b: Mutable<Bundle>) => void, RegExp][] = [
    [
      '4afe9ea1cdcc shape: a hand already ahead promised both figures',
      (b) => {
        const scenario = scenarioIn(b, 'fl-combo-draw-already-ahead');
        scenario.commonMistakes = [
          ...scenario.commonMistakes,
          'The app will show you both figures side by side.',
        ];
      },
      /is ahead on this board/,
    ],
    [
      'an underdog said to be refused',
      (b) => {
        const scenario = scenarioIn(b, 'fl-flush-draw-counting-outs');
        scenario.reasoning = `${scenario.reasoning} The app declines to print one here.`;
      },
      /is not ahead on this board/,
    ],
    [
      'a favourite that is behind now said to be refused, the equity test this replaced',
      (b) => {
        const scenario = scenarioIn(b, 'eq-rule-of-four-big-draw-flop');
        scenario.reasoning = `${scenario.reasoning} The app declines to print one here.`;
      },
      /eq-rule-of-four-big-draw-flop: .*is not ahead on this board/,
    ],
    [
      'a lesson promise on a count over the ceiling',
      (b) => firstCalc(b, 'ruleOf24', (c) => (c.outs = 60)),
      /cannot print/,
    ],
    [
      'a refusal negated',
      rewriteOnce('the app declines', 'the app never declines'),
      /says "never" outside its claim/,
    ],
  ];
  for (const [name, mutate, expected] of mutants) {
    const copy = shipped();
    mutate(copy);
    const found = ruleOfThumbProblems(copy).problems;
    assert.ok(
      found.some((one) => expected.test(one)),
      `${name} was not reported: ${JSON.stringify(found)}`,
    );
  }
  console.log(`      proved (exhaustive over the bundled ${promises} promises and ${refusals} refusals)`);
});

/** Every sentence a learner reads outside the scenarios, with where it came from. */
function teachingSentences(bundle: Bundle): { where: string; sentence: string }[] {
  const out: { where: string; sentence: string }[] = [];
  const add = (where: string, text: string | undefined): void => {
    for (const sentence of sentencesOf(text ?? '')) out.push({ where, sentence });
  };
  for (const lesson of bundle.lessons) {
    add(lesson.id, lesson.summary);
    for (const takeaway of lesson.keyTakeaways) add(lesson.id, takeaway);
    for (const block of lesson.blocks) {
      if ('text' in block) add(lesson.id, block.text);
      if ('items' in block) for (const item of block.items) add(lesson.id, item);
      if ('explanation' in block) add(lesson.id, block.explanation);
      if ('caption' in block) add(lesson.id, block.caption);
    }
  }
  for (const quiz of bundle.quizzes) {
    add(quiz.id, quiz.reviewAdvice);
    for (const question of quiz.questions) {
      add(question.id, question.prompt);
      add(question.id, question.explanation);
      if (question.kind === 'multipleChoice') {
        for (const option of question.options) add(question.id, option);
        for (const note of question.optionNotes ?? []) add(question.id, note);
      }
    }
  }
  for (const entry of bundle.glossary) add(`glossary ${entry.id}`, entry.definition);
  return out;
}

type RuinInput = { bankrollBb: number; winRateBbPer100: number; standardDeviationBbPer100: number };

interface ModelTally {
  widthDirection: number;
  widthRatio: number;
  widthRoot: number;
  exponentSquared: number;
  ruinDirection: number;
  exponentLinear: number;
  sameExponent: number;
  finiteLower: number;
  flipLoses: number;
  flatBelowFirst: number;
  markupVaries: number;
  headsUpLinear: number;
  winnerTakeAll: number;
  icmFigures: number;
  icmDirection: number;
}

/** What the bundle holds today; content is fixed, so one sentence falling out of its shape is a shortfall. */
const MODEL_FLOORS: ModelTally = {
  widthDirection: 1,
  widthRatio: 2,
  widthRoot: 1,
  exponentSquared: 5,
  ruinDirection: 10,
  exponentLinear: 3,
  sameExponent: 2,
  finiteLower: 3,
  flipLoses: 3,
  flatBelowFirst: 1,
  markupVaries: 2,
  headsUpLinear: 3,
  winnerTakeAll: 1,
  icmFigures: 5,
  icmDirection: 1,
};

/** Negations that are part of a read claim: heads-up is not a loss, tripling does not divide by three. */
const MODEL_OWNED = [
  /^Heads-up it is not:/,
  /\btripling it does not divide the risk by three\b/,
  /\bso it is not a fixed markup you can memorise\b/,
  /\bwhich is powerful but not the largest effect here\b/,
  /\bwhat ICM does not know\b/,
];

/** Each phrase is one heads-up claim, counted on its own so that losing one of them is a shortfall. */
const HEADS_UP_CLAIMS = [
  /\bwith two players the model is exactly linear in stack size\b/,
  /\ba chip-neutral flip is prize-neutral\b/,
  /\bheads-up, where the model is linear, it understates by nothing\b/,
];

const RUIN_FIELDS = {
  bankroll: 'bankrollBb',
  edge: 'winRateBbPer100',
  'standard deviation': 'standardDeviationBbPer100',
} as const;

/** "falls exponentially as the bankroll grows", "rises with the standard deviation". */
const RUIN_DIRECTION =
  /\b(rises|falls) (?:exponentially )?(?:with|as) (?:the )?(bankroll|edge|standard deviation)(?: grows)?(?:,? and (?:with )?(?:the )?(bankroll|edge)(?: grows)?)?/g;

const near = (a: number, b: number, relative = 1e-9): boolean =>
  Math.abs(a - b) <= relative * Math.max(1, Math.abs(b));

/** Payout ladders with every paid place worth less than the one above it, and stacks across a wide spread. */
const LADDERS3 = [
  [50, 30, 20],
  [60, 40, 0],
  [70, 30, 0],
  [40, 35, 25],
  [100, 1, 0],
  [34, 33, 32],
  [90, 10, 0],
];
const STACK_STEPS = [10, 50, 100, 200, 400];

/** Ladders that pay every place below first the same, where the model is linear and a flip costs nothing. */
const FLAT3 = [
  [40, 30, 30],
  [50, 25, 25],
  [100, 0, 0],
];
const LADDERS4 = [
  [40, 30, 20, 10],
  [50, 30, 20, 0],
  [40, 30, 15, 15],
  [50, 30, 10, 10],
  [40, 25, 25, 10],
];
const FLAT4 = [
  [40, 20, 20, 20],
  [100, 0, 0, 0],
];

/** Hero `h` all in against `o` (equal, slightly more, three times), a third stack `x` across the steps, any more at 100. */
const stackGrid = (others: number): number[][] =>
  STACK_STEPS.flatMap((h) =>
    [h, h + 50, 3 * h].flatMap((o) => STACK_STEPS.map((x) => [h, o, x, ...Array(others - 1).fill(100)])),
  );

const FLIP_SPOTS: [number[], number[]][] = [
  [
    [200, 200],
    [70, 30],
  ],
  [
    [100, 100, 100],
    [40, 30, 30],
  ],
  ...[...LADDERS3, ...FLAT3].flatMap((ladder) =>
    stackGrid(1).map((stacks): [number[], number[]] => [stacks, ladder]),
  ),
  ...[...LADDERS4, ...FLAT4].flatMap((ladder) =>
    stackGrid(2).map((stacks): [number[], number[]] => [stacks, ladder]),
  ),
];

const paysBelowFirstAlike = (ladder: readonly number[]): boolean =>
  ladder.slice(1).every((prize) => prize === ladder[1]);

/** icm-q2's call of hero's last 8 into 13 at exactly the chip break-even 8/21, minus folding. */
function breakEvenCallGain(payouts: readonly number[], x: number): number {
  const fold = icmShares([8, 13, x], payouts)[0] ?? 0;
  const win = icmShares([21, 0, x], payouts)[0] ?? 0;
  const lose = payouts.at(-1) ?? 0;
  return (8 / 21) * win + (13 / 21) * lose - fold;
}

/** Hero all in for `h` against a covering `o`, the other stacks watching. Prize equity after minus before. */
function flipGain(stacks: readonly number[], payouts: readonly number[]): number {
  const [h = 0, o = 0, ...rest] = stacks;
  const before = icmShares(stacks, payouts)[0] ?? 0;
  const won = icmShares([2 * h, o - h, ...rest], payouts)[0] ?? 0;
  const lost = payouts[stacks.length - 1] ?? 0;
  return 0.5 * won + 0.5 * lost - before;
}

/**
 * Claims about the shape of the variance, risk-of-ruin and ICM models, each re-derived from the
 * closed forms in `oracle.ts`. A claim is recognised by its wording; the tally counts what was read.
 */
function modelClaimProblems(bundle: Bundle): { problems: string[]; tally: ModelTally } {
  const problems: string[] = [];
  const tally = Object.fromEntries(Object.keys(MODEL_FLOORS).map((key) => [key, 0])) as unknown as ModelTally;
  const read: ReadSentence[] = [];
  const ruinCalcs: RuinInput[] = allCalculations(bundle).flatMap(({ calc }) =>
    calc.kind === 'riskOfRuin' ? [calc] : [],
  );
  const scaled = (calc: RuinInput, what: keyof typeof RUIN_FIELDS, by: number): number =>
    ruinForever({ ...calc, [RUIN_FIELDS[what]]: by * calc[RUIN_FIELDS[what]] });
  const ICM_FIGURE = /Chip share is|Prize equity is|-point gap between chip share and prize share/;

  for (const lesson of bundle.lessons) {
    let previous: Extract<LiveCalculation, { kind: 'variance' }> | null = null;
    for (const block of lesson.blocks) {
      if (block.kind !== 'liveCalculation') continue;
      const calc = block.calculation;
      if (calc.kind === 'icm') {
        const shares = icmShares(calc.stacks, calc.payouts);
        const pool = calc.payouts.reduce((sum, one) => sum + one, 0);
        const chips = calc.stacks.reduce((sum, one) => sum + one, 0);
        const chipShare = /Chip share is (\d+) \/ (\d+)/.exec(block.caption);
        const prizeShare = /Prize equity is (\d+) \/ (\d+)/.exec(block.caption);
        for (const [match, expected] of [
          [chipShare, calc.stacks.map((stack) => (100 * stack) / chips)],
          [prizeShare, shares.map((share) => (100 * share) / pool)],
        ] as const) {
          if (match === null) continue;
          tally.icmFigures += 1;
          const stated = [Number(match[1]), Number(match[2])];
          if (stated.some((value, index) => Math.round(expected[index] ?? Number.NaN) !== value)) {
            problems.push(
              `${lesson.id}: "${match[0]}" but the model gives ${expected.map((one) => one.toFixed(2)).join(' / ')}`,
            );
          }
        }
        const short = /\bthe short stack is worth (more|less) than its chips\b/.exec(block.caption);
        if (short !== null) {
          tally.icmDirection += 1;
          const seat = calc.stacks.indexOf(Math.min(...calc.stacks));
          const more = (shares[seat] ?? 0) / pool > (calc.stacks[seat] ?? 0) / chips;
          if (more !== (short[1] === 'more'))
            problems.push(`${lesson.id}: the short stack is not worth ${short[1]}`);
        }
        for (const sentence of sentencesWith(block.caption, ICM_FIGURE))
          read.push({ where: lesson.id, sentence });
      }
      if (calc.kind !== 'variance') continue;
      if (previous !== null) {
        const ratio = sampleSpread(calc).deviation / sampleSpread(previous).deviation;
        const handsRatio = calc.hands / previous.hands;
        for (const sentence of sentencesOf(block.caption)) {
          if (!/\b(?:interval|width|spread)\b/.test(sentence) || /\buncertainty\b/.test(sentence)) continue;
          const narrows = /\b(?:narrows|narrower|shrinks|tighter)\b/.test(sentence);
          const widens = /\b(?:widens|wider|as wide|grows)\b/.test(sentence);
          if (!narrows && !widens) continue;
          tally.widthDirection += 1;
          read.push({ where: lesson.id, sentence });
          if (narrows === ratio > 1) {
            problems.push(
              `${lesson.id}: "${sentence.slice(0, 80)}" but the spread goes ${previous.hands} -> ${calc.hands} hands by x${ratio}`,
            );
          }
          const times = [
            ...sentence.matchAll(
              /(?:\b(?:spread|interval|width) is |: )([\w-]+) times (the hands|as wide)\b/g,
            ),
          ];
          for (const [, word, what] of times) {
            tally.widthRatio += 1;
            const stated = WORD_NUMBERS[word ?? ''];
            const actual = what === 'the hands' ? handsRatio : ratio;
            if (stated === undefined || !near(stated, actual)) {
              problems.push(`${lesson.id}: "${word} times ${what}" but the model gives x${actual}`);
            }
          }
          if (/\bgrows with the square root of the hands\b/.test(sentence)) {
            tally.widthRoot += 1;
            if (!near(ratio, Math.sqrt(handsRatio)))
              problems.push(`${lesson.id}: the spread grows by x${ratio}, not the root of x${handsRatio}`);
          }
        }
      }
      previous = calc;
    }
  }

  for (const { where, sentence } of [...teachingSentences(bundle)]) {
    const at = `${where}: "${sentence.slice(0, 90)}"`;
    const before = Object.values(tally).reduce((sum, one) => sum + one, 0);
    if (/rises with the square of the standard deviation/.test(sentence)) {
      for (const calc of ruinCalcs) {
        const ratio = scaled(calc, 'standard deviation', 2) / ruinForever(calc);
        problems.push(`${at}: doubling the deviation multiplies the risk by ${ratio.toFixed(3)}, not 4`);
      }
    }
    if (/enters the exponent squared|(?:moves|changes) the exponent by a factor of four/.test(sentence)) {
      tally.exponentSquared += 1;
      for (const calc of ruinCalcs) {
        const doubled = Math.log(scaled(calc, 'standard deviation', 2));
        if (!near(Math.log(ruinForever(calc)) / doubled, 4))
          problems.push(`${at}: the exponent does not move by four`);
      }
    }
    const directions: [string, keyof typeof RUIN_FIELDS][] = [
      ...[...sentence.matchAll(RUIN_DIRECTION)].flatMap(([, verb, first, second]) =>
        [first, second].flatMap((what) =>
          what === undefined
            ? []
            : [[verb ?? '', what as keyof typeof RUIN_FIELDS] as [string, keyof typeof RUIN_FIELDS]],
        ),
      ),
      ...[...sentence.matchAll(/\bby a factor of four - and in the (harmful|helpful) direction\b/g)].map(
        ([, way]): [string, keyof typeof RUIN_FIELDS] => [
          way === 'harmful' ? 'rises' : 'falls',
          'standard deviation',
        ],
      ),
    ];
    for (const [verb, what] of directions) {
      tally.ruinDirection += 1;
      for (const calc of ruinCalcs) {
        const rises = scaled(calc, what, 2) > ruinForever(calc);
        if (rises !== (verb === 'rises'))
          problems.push(`${at}: risk does not ${verb.slice(0, -1)} with the ${what}`);
      }
    }
    if (/\bdoubling either has the same effect and both reduce risk\b/.test(sentence)) {
      tally.exponentLinear += 1;
      for (const calc of ruinCalcs) {
        const bank = scaled(calc, 'bankroll', 2);
        if (!near(bank, scaled(calc, 'edge', 2)) || !(bank < ruinForever(calc)))
          problems.push(`${at}: doubling the bankroll gives ${bank}, the edge ${scaled(calc, 'edge', 2)}`);
      }
    }
    const magnitude =
      /\bDoubling the bankroll doubles the exponent's magnitude in the (helpful|harmful) direction(, which is powerful but not the largest effect here)?/.exec(
        sentence,
      );
    if (magnitude !== null) {
      tally.exponentLinear += 1;
      for (const calc of ruinCalcs) {
        const bank = scaled(calc, 'bankroll', 2);
        if (
          !near(Math.log(bank) / Math.log(ruinForever(calc)), 2) ||
          bank < ruinForever(calc) !== (magnitude[1] === 'helpful')
        )
          problems.push(`${at}: doubling the bankroll moves the exponent to ${Math.log(bank)}`);
        const deviation = Math.log(ruinForever(calc)) / Math.log(scaled(calc, 'standard deviation', 2));
        if (magnitude[2] !== undefined && !(deviation > 2))
          problems.push(`${at}: doubling the deviation moves the exponent by ${deviation}, not more than 2`);
      }
    }
    if (
      /\btripling it does not divide the risk by three - it does something considerably more dramatic\b/.test(
        sentence,
      )
    ) {
      tally.exponentLinear += 1;
      for (const calc of ruinCalcs) {
        if (!(scaled(calc, 'bankroll', 3) < ruinForever(calc) / 3))
          problems.push(
            `${at}: tripling the bankroll gives ${scaled(calc, 'bankroll', 3)}, not below a third`,
          );
      }
    }
    if (
      /\bbankroll and win rate enter the exponent in (?:exactly|precisely) the same way|tripling the win rate instead would have produced exactly the same/.test(
        sentence,
      )
    ) {
      tally.sameExponent += 1;
      for (const calc of ruinCalcs) {
        const moreBank = scaled(calc, 'bankroll', 3);
        const moreEdge = scaled(calc, 'edge', 3);
        if (!near(moreBank, moreEdge))
          problems.push(`${at}: ${moreBank} for the bankroll, ${moreEdge} for the edge`);
      }
    }
    const allHigher = /every one of those assumptions makes the real risk higher/.test(sentence);
    if (
      allHigher ||
      /\bplaying a finite stretch(?: rather than for ever,)? (?:both )?make it lower\b/.test(sentence)
    ) {
      if (!allHigher) tally.finiteLower += 1;
      for (const calc of ruinCalcs) {
        const within = ruinWithin(calc, 100_000);
        const forever = ruinForever(calc);
        if (allHigher && within < forever) {
          problems.push(
            `${at}: a finite 100,000 hands gives ${within.toFixed(4)}, below the ${forever.toFixed(4)} shown`,
          );
        }
        if (!allHigher && !(within < forever))
          problems.push(`${at}: a finite stretch gives ${within}, not below ${forever}`);
      }
    }
    if (
      /\b(?:coin flip|break-even in chips)\b[^.]*\b(?:loses prize equity|is a loss in prize terms)\b/.test(
        sentence,
      )
    ) {
      tally.flipLoses += 1;
      const needsPayoutGap = /\bwhen the payout ladder pays second place more than last place\b/i.test(
        sentence,
      );
      for (const [stacks, ladder] of FLIP_SPOTS) {
        const paysSecondMoreThanLast = (ladder[1] ?? 0) > (ladder.at(-1) ?? 0);
        const expectsLoss = !needsPayoutGap || paysSecondMoreThanLast;
        const gain = flipGain(stacks, ladder);
        if (expectsLoss && !(gain < -1e-9)) {
          problems.push(`${at}: stacks ${stacks} at ${ladder} lose nothing on a flip`);
        } else if (!expectsLoss && !near(gain, 0)) {
          problems.push(
            `${at}: stacks ${stacks} at ${ladder} change prize equity on a chip-neutral flip despite equal lower payouts`,
          );
        }
      }
      for (const ladder of [...LADDERS3, ...FLAT3]) {
        for (const x of [9, 40, 200]) {
          const expectsLoss = !needsPayoutGap || (ladder[1] ?? 0) > (ladder.at(-1) ?? 0);
          const gain = breakEvenCallGain(ladder, x);
          if (expectsLoss ? !(gain < -1e-9) : !near(gain, 0))
            problems.push(`${at}: icm-q2's call at 8/21 beside ${x} at ${ladder} gains ${gain}`);
        }
      }
    }
    if (/\bpays every place below first the same\b/.test(sentence)) {
      tally.flatBelowFirst += 1;
      const flat = FLIP_SPOTS.filter(([, ladder]) => paysBelowFirstAlike(ladder));
      if (flat.length === 0) problems.push(`${at}: no flat ladder to check`);
      for (const [stacks, ladder] of flat) {
        const gain = flipGain(stacks, ladder);
        if (!near(gain, 0)) problems.push(`${at}: stacks ${stacks} at ${ladder} move ${gain} on a flip`);
      }
    }
    if (/\bdepends on the payout schedule and on the other stacks\b/.test(sentence)) {
      tally.markupVaries += 1;
      const byLadder = new Set(LADDERS3.map((ladder) => flipGain([100, 100, 100], ladder).toFixed(9)));
      const byStack = new Set(STACK_STEPS.map((x) => flipGain([100, 100, x], [50, 30, 20]).toFixed(9)));
      if (byLadder.size < 2 || byStack.size < 2) problems.push(`${at}: the cost of a flip does not vary`);
    }
    if (/(?:heads-up|two players)[^.]*(?:\blinear\b|prize-neutral|understates by nothing)/i.test(sentence)) {
      tally.headsUpLinear += HEADS_UP_CLAIMS.filter((claim) => claim.test(sentence)).length;
      for (const [first, second] of [
        [70, 30],
        [65, 35],
        [100, 0],
        [50, 50],
      ] as const) {
        for (const h of STACK_STEPS) {
          for (const o of STACK_STEPS) {
            const share = icmShares([h, o], [first, second])[0] ?? 0;
            if (!near(share, second + ((first - second) * h) / (h + o)))
              problems.push(`${at}: ${h}/${o} is not linear`);
            if (o >= h && !near(flipGain([h, o], [first, second]), 0, 1e-12))
              problems.push(`${at}: a ${h}/${o} flip moves prize equity`);
          }
        }
      }
    }
    if (/\bwinner-take-all structure, the two figures coincide\b/.test(sentence)) {
      tally.winnerTakeAll += 1;
      for (const h of STACK_STEPS) {
        for (const o of STACK_STEPS) {
          const stacks = [h, o, 100];
          const share = icmShares(stacks, [100, 0, 0])[0] ?? 0;
          if (!near(share, (100 * h) / (h + o + 100))) problems.push(`${at}: ${stacks} gives ${share}`);
        }
      }
    }
    if (Object.values(tally).reduce((sum, one) => sum + one, 0) > before) read.push({ where, sentence });
  }

  for (const quiz of bundle.quizzes) {
    for (const question of quiz.questions) {
      if (question.kind !== 'numeric' || question.calculation.kind !== 'icm') continue;
      const calc = question.calculation;
      const chip = /Chip share is (\d+)%/.exec(question.explanation);
      const prize = /Prize equity is (\d+)%/.exec(question.explanation);
      const gap = /\bThe (\d+)-point gap between chip share and prize share\b/.exec(question.explanation);
      const leader = calc.stacks.indexOf(Math.max(...calc.stacks));
      const chips = (100 * (calc.stacks[leader] ?? 0)) / calc.stacks.reduce((sum, one) => sum + one, 0);
      const prizeShare =
        (100 * (icmShares(calc.stacks, calc.payouts)[leader] ?? 0)) /
        calc.payouts.reduce((s, one) => s + one, 0);
      for (const [match, expected] of [
        [chip, chips],
        [prize, prizeShare],
        [gap, chips - prizeShare],
      ] as const) {
        if (match === null) continue;
        tally.icmFigures += 1;
        if (Math.round(expected) !== Number(match[1]))
          problems.push(`${question.id}: "${match[0]}" but the model gives ${expected}`);
      }
      for (const sentence of sentencesWith(question.explanation, ICM_FIGURE))
        read.push({ where: question.id, sentence });
    }
  }
  problems.push(...negationProblems(read, MODEL_OWNED), ...floorProblems(tally, MODEL_FLOORS));
  return { problems, tally };
}

test('what the lessons say about the variance, ruin and ICM models is what the closed forms give', () => {
  const { problems, tally } = modelClaimProblems(content());
  assert.deepEqual(problems, []);

  const lessonWith = (b: Mutable<Bundle>, id: string) => {
    const lesson = b.lessons.find((one) => one.id === id);
    assert.ok(lesson !== undefined, `no lesson ${id}`);
    return lesson;
  };
  const mutants: [string, (b: Mutable<Bundle>) => void, RegExp][] = [
    [
      '240633614bf2 shape: the longer sample said to narrow',
      (b) => {
        for (const block of lessonWith(b, 'variance').blocks) {
          if (
            block.kind === 'liveCalculation' &&
            block.calculation.kind === 'variance' &&
            block.calculation.hands === 250000
          ) {
            block.caption = `${block.caption} Notice that the interval narrows with the square root of the hands.`;
          }
        }
      },
      /but the spread goes/,
    ],
    [
      '240633614bf2 shape: risk said to rise with the square of the deviation',
      (b) =>
        lessonWith(b, 'sample-size-and-risk-of-ruin').keyTakeaways.push(
          'Risk rises with the square of the standard deviation.',
        ),
      /not 4/,
    ],
    [
      '240633614bf2 shape: every assumption said to raise the risk',
      (b) =>
        lessonWith(b, 'sample-size-and-risk-of-ruin').keyTakeaways.push(
          'The model assumes infinite play, and every one of those assumptions makes the real risk higher than the number shown.',
        ),
      /below the/,
    ],
    [
      'a spread multiple that is the hands multiple',
      (b) => {
        for (const block of lessonWith(b, 'variance').blocks) {
          if (
            block.kind === 'liveCalculation' &&
            block.calculation.kind === 'variance' &&
            block.calculation.hands === 250000
          ) {
            block.caption = `${block.caption} The spread is twenty-five times as wide.`;
          }
        }
      },
      /twenty-five times as wide/,
    ],
    [
      'a prize equity that is the chip share',
      (b) =>
        questionIn(b, 'icm-q6', (q) => {
          q.explanation = q.explanation.replace(/Prize equity is \d+%/, 'Prize equity is 75%');
        }),
      /Prize equity is 75%/,
    ],
    [
      'M4: heads-up said not to be linear',
      rewriteOnce('the model is exactly linear in stack size', 'the model is still not linear in stack size'),
      /says "not" outside its claim/,
    ],
    [
      'the quiz explanation claims a loss heads-up',
      rewriteOnce(
        'When the payout ladder pays second place more than last place, the chips you can win',
        'The chips you can win',
      ),
      /icm-q3.*200,200 at 70,30 lose nothing/,
    ],
    [
      'the quiz review advice claims a loss with flat lower payouts',
      rewriteOnce(
        'for your tournament life loses prize equity only when the payout ladder pays second place more than last place',
        'for your tournament life loses prize equity with three or more players left',
      ),
      /quiz-tournament-chips-and-icm.*100,100,100 at 40,30,30 lose nothing/,
    ],
    [
      'the flat-ladder case falls out of its shape',
      rewriteOnce('pays every place below first the same', 'pays every place below first alike'),
      /read 0 flatBelowFirst claims, floor 1/,
    ],
    [
      'the flat-ladder case said not to be linear',
      rewriteOnce('and so is any ladder that pays', 'and so is not any ladder that pays'),
      /says "not" outside its claim/,
    ],
    [
      'the lesson restored to a loss with three or more players left whatever the ladder',
      rewriteOnce(
        'Read the payout ladder as the prizes still to be won, one for each player left. When the payout ladder pays second place more than last place, the chips you stand to win are worth less each than the chips you stand to lose, so an',
        'The chips you stand to win are worth less each than the chips you stand to lose. With three or more players left, an',
      ),
      /tournament-chips-and-icm.*100,100,100 at 40,30,30 lose nothing/,
    ],
    [
      'M5: the three-handed flip said never to lose',
      rewriteOnce('is a loss in prize terms', 'is never a loss in prize terms'),
      /read 2 flipLoses claims/,
    ],
    [
      'risk said to fall with the deviation',
      rewriteOnce(
        'and rises with the standard deviation, which enters the exponent squared and makes',
        'and falls with the standard deviation, which enters the exponent squared and makes',
      ),
      /risk does not fall with the standard deviation/,
    ],
    [
      'a finite stretch said not to lower the risk',
      rewriteOnce('for ever, both make it lower', 'for ever, both do not make it lower'),
      /read 2 finiteLower claims/,
    ],
    [
      'bankroll and edge said not to enter alike',
      rewriteOnce('win rate enter the exponent in exactly', 'win rate do not enter the exponent in exactly'),
      /read 1 sameExponent claims/,
    ],
    [
      'the spread multiple negated',
      rewriteOnce('the spread is five times as wide', 'the spread is not five times as wide'),
      /read 1 widthRatio claims/,
    ],
    [
      'the short stack said to be worth less',
      rewriteOnce('short stack is worth more than its chips', 'short stack is worth less than its chips'),
      /short stack is not worth less/,
    ],
    ['a gap that is not the gap', rewriteOnce('The 15-point gap', 'The 25-point gap'), /25-point gap/],
    [
      'winner-take-all said never to coincide',
      rewriteOnce('the two figures coincide', 'the two figures never coincide'),
      /read 0 winnerTakeAll claims/,
    ],
    [
      'doubling said to raise the risk',
      rewriteOnce('and both reduce risk', 'and both raise risk'),
      /read 2 exponentLinear claims/,
    ],
    [
      'the three-handed flip said to gain',
      rewriteOnce('is a loss in prize terms', 'is a gain rather than a loss in prize terms'),
      /read 2 flipLoses claims/,
    ],
    [
      'a finite stretch said to raise the risk',
      rewriteOnce('for ever, both make it lower', 'for ever, both make it higher rather than lower'),
      /read 2 finiteLower claims/,
    ],
    [
      'bankroll and edge said to fail to enter alike',
      rewriteOnce('win rate enter the exponent in exactly', 'win rate fail to enter the exponent in exactly'),
      /read 1 sameExponent claims/,
    ],
    [
      'the spread multiple hedged',
      rewriteOnce('the spread is five times as wide', 'the spread is nowhere near five times as wide'),
      /read 1 widthRatio claims/,
    ],
    [
      'the spread said to grow with the hands',
      rewriteOnce('grows with the square root of the hands', 'grows with the square of the hands'),
      /read 0 widthRoot claims/,
    ],
  ];
  for (const [name, mutate, expected] of mutants) {
    const copy = shipped();
    mutate(copy);
    const found = modelClaimProblems(copy).problems;
    assert.ok(
      found.some((one) => expected.test(one)),
      `${name} was not reported: ${JSON.stringify(found)}`,
    );
  }
  console.log(
    `      proved (exhaustive over the bundled sentences of the read shapes: ${JSON.stringify(tally)})`,
  );
});

type Json = Record<string, unknown>;

const asRecord = (value: unknown, what: string): Json => {
  assert.ok(typeof value === 'object' && value !== null && !Array.isArray(value), `${what} is not an object`);
  return value as Json;
};
const asList = (value: unknown, what: string): unknown[] => {
  assert.ok(Array.isArray(value), `${what} is not a list`);
  return value;
};

interface Site {
  readonly path: string;
  readonly node: Json;
}

/** Every raw node of one shape, with the path `collectContentProblems` reports it under. */
function rawSites(raw: RawContent, pick: (node: Json) => boolean): Site[] {
  const sites: Site[] = [];
  raw.quizzes.forEach((quiz, q) => {
    asList(asRecord(quiz, 'quiz')['questions'], 'questions').forEach((question, i) => {
      const node = asRecord(question, 'question');
      if (pick(node)) sites.push({ path: `quizzes[${q}].questions[${i}]`, node });
      const calc = node['calculation'];
      if (calc !== undefined && pick(asRecord(calc, 'calculation'))) {
        sites.push({
          path: `quizzes[${q}].questions[${i}].calculation`,
          node: asRecord(calc, 'calculation'),
        });
      }
    });
  });
  raw.lessons.forEach((lesson, l) => {
    asList(asRecord(lesson, 'lesson')['blocks'], 'blocks').forEach((block, b) => {
      const calc = asRecord(block, 'block')['calculation'];
      if (calc !== undefined && pick(asRecord(calc, 'calculation'))) {
        sites.push({ path: `lessons[${l}].blocks[${b}].calculation`, node: asRecord(calc, 'calculation') });
      }
    });
  });
  return sites;
}

interface RawMutation {
  readonly name: string;
  /** Picks the nodes this mutation applies to. */
  readonly pick: (node: Json) => boolean;
  /** Changes the node; returns the text a refusal must contain beyond the node's own path. */
  readonly apply: (node: Json, next: () => number) => string;
}

const choose = <T>(items: readonly T[], next: () => number): T =>
  items[Math.floor(next() * items.length)] as T;

/** Each one breaks a rule the content contract states; none is a matter of taste. */
const RAW_MUTATIONS: readonly RawMutation[] = [
  {
    name: 'a numeric unit that is no unit',
    pick: (n) => n['kind'] === 'numeric',
    apply: (n, next) => {
      n['unit'] = choose(['units', 'bb', 'percentage', '', 'Chips'], next);
      return '.unit';
    },
  },
  {
    name: 'a tolerance below zero or above a thousand',
    pick: (n) => n['kind'] === 'numeric',
    apply: (n, next) => {
      n['tolerance'] = next() < 0.5 ? -(1 + Math.floor(next() * 50)) : 1001 + Math.floor(next() * 5000);
      return '.tolerance';
    },
  },
  {
    name: 'a correct index that names no option',
    pick: (n) => n['kind'] === 'multipleChoice',
    apply: (n, next) => {
      const count = asList(n['options'], 'options').length;
      n['correctIndex'] = choose([count, count + 3, -1, 0.5], next);
      return '.correctIndex';
    },
  },
  {
    name: 'option notes that no longer line up',
    pick: (n) => n['kind'] === 'multipleChoice' && Array.isArray(n['optionNotes']),
    apply: (n, next) => {
      const notes = asList(n['optionNotes'], 'optionNotes');
      if (next() < 0.5) notes.pop();
      else notes.push('An extra note for an option that does not exist.');
      return '.optionNotes';
    },
  },
  {
    name: 'an outs count without the opponent’s exact two cards',
    pick: (n) => n['kind'] === 'outs',
    apply: (n, next) => {
      const roll = Math.floor(next() * 4);
      if (roll === 0) Reflect.deleteProperty(n, 'opponentCards');
      else n['opponentCards'] = ['As', 'AsKsQs', 'AA, KK'][roll - 1];
      return '.opponentCards';
    },
  },
  {
    name: 'an equity opponent that is not one two-card hand',
    pick: (n) => n['kind'] === 'equity',
    apply: (n, next) => {
      const opponents = asList(n['opponents'], 'opponents');
      opponents[0] = choose(['AA, KK', 'top:10', 'QQ+', 'AKs', 'As', 'AsKsQs'], next);
      return '.opponents[0]';
    },
  },
  {
    name: 'a question id that is not a content id',
    pick: (n) => typeof n['prompt'] === 'string',
    apply: (n, next) => {
      n['id'] = choose(['Bad Id', '-leading', 'trailing-', 'x'.repeat(90), 'under_score'], next);
      return '.id';
    },
  },
  {
    name: 'a call EV equity outside [0, 1]',
    pick: (n) => n['kind'] === 'callEv',
    apply: (n, next) => {
      n['equity'] = next() < 0.5 ? 1 + next() + 1e-6 : -(next() + 1e-6);
      return '.equity';
    },
  },
];

const RAW_CASES = 400;
const RAW_SEED = 1;
const RAW_FLOOR_PER_KIND = 25;

test('the content contract refuses every bundled item mutated out of range, at the mutated path', () => {
  const raw = readRawContent();
  assert.deepEqual(collectContentProblems(raw), [], 'the shipped content must load cleanly first');
  const next = mulberry32(RAW_SEED);
  const reached = new Map<string, number>();
  for (let index = 0; index < RAW_CASES; index += 1) {
    const mutation = RAW_MUTATIONS[index % RAW_MUTATIONS.length] as RawMutation;
    const copy = structuredClone(raw);
    const sites = rawSites(copy, mutation.pick);
    assert.ok(sites.length > 0, `${mutation.name}: no bundled item to mutate`);
    const site = choose(sites, next);
    const suffix = mutation.apply(site.node, next);
    const expected = `${site.path}${suffix}`;
    const problems = collectContentProblems(copy);
    assert.ok(
      problems.some((problem) => problem.startsWith(expected)),
      `case ${index} (seed ${RAW_SEED}): ${mutation.name} at ${expected} was accepted or reported elsewhere: ` +
        JSON.stringify(problems),
    );
    reached.set(mutation.name, (reached.get(mutation.name) ?? 0) + 1);
  }
  for (const mutation of RAW_MUTATIONS) {
    const count = reached.get(mutation.name) ?? 0;
    assert.ok(count >= RAW_FLOOR_PER_KIND, `${mutation.name}: ${count} cases, floor ${RAW_FLOOR_PER_KIND}`);
  }
  console.log(
    `      property-tested (${RAW_CASES} cases, seed ${RAW_SEED}, ${RAW_MUTATIONS.length} rules, each >= ${RAW_FLOOR_PER_KIND})`,
  );
});

interface TableFacts {
  /** Seat order on the flop of a six-handed limped pot the button folded, as the engine runs it. */
  readonly flopOrder: readonly number[];
  readonly preflopOrder: readonly number[];
  readonly bigBlindMayCheckFacingBlinds: boolean;
  /** Heads-up: which seat the engine charges the big blind, button at 0. */
  readonly headsUpBigBlindSeat: number;
}

function dealTable(players: number): HandState {
  return startHand({
    handId: 'glossary',
    roomId: 'glossary',
    handNumber: 1,
    config: { smallBlind: 1, bigBlind: 2, ante: 0, maxSeats: 6, actionTimeoutSeconds: 30 },
    buttonSeat: 0,
    seats: Array.from({ length: players }, (_, seat) => ({ seat, playerId: `p${seat}`, stack: 1000 })),
    random: createDeterministicRandomForTests(1),
  }).state;
}

function tableFacts(): TableFacts {
  let state = dealTable(6);
  const preflopOrder: number[] = [];
  let bigBlindMayCheckFacingBlinds = false;
  while (state.street === 'preflop' && state.toAct !== null) {
    const seat = state.toAct;
    preflopOrder.push(seat);
    const legal = legalActions(state, seat).map((one) => one.type);
    if (seat === 2) bigBlindMayCheckFacingBlinds = state.betLevel > 0 && legal.includes('check');
    const type = seat === 0 ? 'fold' : legal.includes('check') ? 'check' : 'call';
    state = applyAction(state, seat, { type }).state;
  }
  const flopOrder: number[] = [];
  while (state.street === 'flop' && state.toAct !== null) {
    flopOrder.push(state.toAct);
    state = applyAction(state, state.toAct, { type: 'check' }).state;
  }
  const headsUp = dealTable(2);
  const bigBlind = headsUp.seats.reduce((top, seat) =>
    seat.committedThisStreet > top.committedThisStreet ? seat : top,
  );
  return { flopOrder, preflopOrder, bigBlindMayCheckFacingBlinds, headsUpBigBlindSeat: bigBlind.seat };
}

/** The exact chance that at least one of `outs` cards lands in two draws from 47 unseen. */
const hitTwo = (outs: number): number => 100 * (1 - ((47 - outs) * (46 - outs)) / (47 * 46));

/** Every shape the glossary checker reads; the negation guard runs over the sentences these match. */
const GLOSSARY = {
  everyStreet: /on every street after it/,
  smallBlindFirst: /small blind is first of all/,
  bigBlindTwoLeft: /two seats left of the button/,
  checkOnlyNoBet: /Checking is only available when no bet has been made/,
  checkBigBlind: /includes the big blind preflop in an unraised pot/,
  cleanBar: /at or above (\d+)% against/,
  dirtyBars: /above (\d+)% and below the (\d+)%/,
  ruleOfTwo: /multiply your outs by two/,
  stub: /each out is worth about ([\d.]+)%/,
  overstates: /reads too high from (\w+) outs up/,
  understates: /two-times form understates/,
  cutoffLast: /(On the flop, turn and river )?\b[Ii]t acts (last|second-to-last) whenever the button folds/g,
  worked: /at (\d+) outs (?:it says )?(\d+)% against (?:a true )?([\d.]+)%/g,
};

const GLOSSARY_FLOORS: GlossaryTally = {
  seats: 2,
  blinds: 1,
  check: 1,
  bars: 2,
  ruleNumbers: 3,
  ruleDirections: 2,
};

/** Negations that are part of a read claim: a clean out does not merely put you in front. */
const GLOSSARY_OWNED = [/\bdoes not merely put you in front\b/];

interface GlossaryTally {
  seats: number;
  blinds: number;
  check: number;
  bars: number;
  ruleNumbers: number;
  ruleDirections: number;
}

/**
 * Glossary sentences about seat order, blinds, checking, the outs bars and the rule of 2 and 4,
 * against the engine's own hand and the exact hit probability. Six-handed, button 0: SB 1, BB 2,
 * UTG 3, cutoff 5, so by the rules the flop order is 1..5 and the preflop order starts at 3.
 */
function glossaryProblems(bundle: Bundle): { problems: string[]; tally: GlossaryTally } {
  const facts = tableFacts();
  const problems: string[] = [];
  const tally: GlossaryTally = { seats: 0, blinds: 0, check: 0, bars: 0, ruleNumbers: 0, ruleDirections: 0 };
  const ruleFlop = [1, 2, 3, 4, 5];
  if (facts.flopOrder.join() !== ruleFlop.join())
    problems.push(`engine flop order ${facts.flopOrder} is not ${ruleFlop}`);
  if (facts.preflopOrder[0] !== 3)
    problems.push(`engine preflop order ${facts.preflopOrder} does not start under the gun`);

  for (const entry of bundle.glossary) {
    const where = `glossary ${entry.id}`;
    const text = entry.definition;
    if (GLOSSARY.everyStreet.test(text)) {
      tally.seats += 1;
      if (facts.flopOrder[0] !== 3)
        problems.push(`${where}: on the flop seat ${facts.flopOrder[0]} acts first, not under the gun`);
    }
    if (GLOSSARY.smallBlindFirst.test(text)) {
      tally.seats += 1;
      if (facts.flopOrder[0] !== 1)
        problems.push(`${where}: the engine opens the flop with seat ${facts.flopOrder[0]}`);
    }
    for (const last of text.matchAll(GLOSSARY.cutoffLast)) {
      tally.seats += 1;
      const orders =
        last[1] === undefined
          ? [facts.preflopOrder.filter((seat) => seat !== 0), facts.flopOrder]
          : [facts.flopOrder];
      for (const order of orders) {
        const at = order.length - 1 - order.lastIndexOf(5);
        if (at !== (last[2] === 'last' ? 0 : 1))
          problems.push(`${where}: the cutoff acts ${at} from last in ${order}`);
      }
    }
    if (GLOSSARY.bigBlindTwoLeft.test(text)) {
      tally.blinds += 1;
      // Heads-up the button posts the small blind, so the big blind sits one seat left of it.
      if (facts.headsUpBigBlindSeat !== 1)
        problems.push(`engine: heads-up big blind at seat ${facts.headsUpBigBlindSeat}`);
      if (!/heads-up/.test(text)) {
        problems.push(
          `${where}: heads-up the big blind is seat ${facts.headsUpBigBlindSeat}, one left of the button`,
        );
      }
    }
    if (GLOSSARY.checkOnlyNoBet.test(text) && facts.bigBlindMayCheckFacingBlinds) {
      tally.check += 1;
      problems.push(`${where}: the big blind may check preflop although the blinds are bets`);
    }
    if (GLOSSARY.checkBigBlind.test(text)) {
      tally.check += 1;
      if (!facts.bigBlindMayCheckFacingBlinds)
        problems.push(`${where}: the engine offers the big blind no check`);
    }
    const clean = GLOSSARY.cleanBar.exec(text);
    if (clean !== null) {
      tally.bars += 1;
      if (Number(clean[1]) !== 100 * DEFAULT_CLEAN_THRESHOLD)
        problems.push(`${where}: the clean bar is ${DEFAULT_CLEAN_THRESHOLD}`);
    }
    const dirty = GLOSSARY.dirtyBars.exec(text);
    if (dirty !== null) {
      tally.bars += 1;
      if (
        Number(dirty[1]) !== 100 * DEFAULT_AHEAD_THRESHOLD ||
        Number(dirty[2]) !== 100 * DEFAULT_CLEAN_THRESHOLD
      ) {
        problems.push(`${where}: the bars are ${DEFAULT_AHEAD_THRESHOLD} and ${DEFAULT_CLEAN_THRESHOLD}`);
      }
    }
    if (GLOSSARY.ruleOfTwo.test(text)) {
      for (const match of text.matchAll(GLOSSARY.worked)) {
        tally.ruleNumbers += 1;
        const outs = Number(match[1]);
        if (Number(match[2]) !== 4 * outs) problems.push(`${where}: four times ${outs} is not ${match[2]}`);
        if (hitTwo(outs).toFixed(1) !== match[3])
          problems.push(`${where}: ${outs} outs hit ${hitTwo(outs).toFixed(2)}%, not ${match[3]}%`);
      }
      const stub = GLOSSARY.stub.exec(text);
      if (stub !== null) {
        tally.ruleNumbers += 1;
        if ((100 / 46).toFixed(2) !== stub[1])
          problems.push(`${where}: one card in 46 is ${(100 / 46).toFixed(3)}%`);
      }
      const from = GLOSSARY.overstates.exec(text);
      const overstates = Array.from({ length: 25 }, (_, i) => i + 1).filter(
        (outs) => 4 * outs > hitTwo(outs),
      );
      tally.ruleDirections += 1;
      if (from === null) {
        problems.push(
          `${where}: the four-times form overstates from ${overstates[0]} outs up, and the entry does not say so`,
        );
      } else if (WORD_NUMBERS[from[1] ?? ''] !== overstates[0] && Number(from[1]) !== overstates[0]) {
        problems.push(`${where}: the four-times form overstates from ${overstates[0]} outs, not ${from[1]}`);
      }
      if (GLOSSARY.understates.test(text)) {
        tally.ruleDirections += 1;
        for (let outs = 1; outs <= 25; outs += 1) {
          if (!(2 * outs < (100 * outs) / 46))
            problems.push(`${where}: two times ${outs} does not understate`);
        }
      }
    }
  }
  const read = bundle.glossary.flatMap((entry) =>
    Object.values(GLOSSARY).flatMap((shape) =>
      sentencesWith(entry.definition, shape).map((sentence) => ({ where: `glossary ${entry.id}`, sentence })),
    ),
  );
  problems.push(...negationProblems(read, GLOSSARY_OWNED), ...floorProblems(tally, GLOSSARY_FLOORS));
  return { problems, tally };
}

test('what the glossary says about seats, blinds, checking and the outs bars is what the engine does', () => {
  const { problems, tally } = glossaryProblems(content());
  assert.deepEqual(problems, []);
  const definition = (b: Mutable<Bundle>, id: string, change: (text: string) => string): void => {
    const entry = b.glossary.find((one) => one.id === id);
    assert.ok(entry !== undefined, `no glossary entry ${id}`);
    entry.definition = change(entry.definition);
  };
  const mutants: [string, (b: Mutable<Bundle>) => void, RegExp][] = [
    [
      'e5e08ceab1 shape: under the gun worst on every street',
      (b) =>
        definition(
          b,
          'under-the-gun',
          (t) => `${t} Every opponent reacts to it on this street and on every street after it.`,
        ),
      /acts first, not under the gun/,
    ],
    [
      'e5e08ceab1 shape: the cutoff last whenever the button folds, preflop included',
      (b) => definition(b, 'cutoff', (t) => `${t} It acts last whenever the button folds.`),
      /the cutoff acts \d+ from last/,
    ],
    [
      'e5e08ceab1 shape: the big blind two seats left with no heads-up exception',
      (b) =>
        definition(
          b,
          'big-blind',
          () => 'The larger forced bet, posted by the player two seats left of the button.',
        ),
      /heads-up the big blind/,
    ],
    [
      'e5e08ceab1 shape: checking only when no bet has been made',
      (b) =>
        definition(
          b,
          'check',
          (t) => `${t} Checking is only available when no bet has been made on the current street.`,
        ),
      /may check preflop/,
    ],
    [
      'e5e08ceab1 shape: the rule of 2 and 4 without its overstatement',
      (b) =>
        definition(
          b,
          'rule-of-2-and-4',
          () =>
            'A table-friendly approximation: multiply your outs by two for one card to come, or by four with two. ' +
            'It is deliberately rough: it treats the unseen deck as fifty cards.',
        ),
      /does not say so/,
    ],
    [
      'a clean bar that is not the app\u2019s',
      (b) => definition(b, 'clean-out', (t) => t.replace(/at or above \d+%/, 'at or above 80%')),
      /the clean bar is/,
    ],
    [
      'a worked hit chance off by a point',
      (b) =>
        definition(b, 'rule-of-2-and-4', (t) => t.replace(/against a true 35\.0%/, 'against a true 36.0%')),
      /9 outs hit/,
    ],
    [
      'the big blind check negated',
      rewriteOnce('which includes the big blind preflop', 'which never includes the big blind preflop'),
      /says "never" outside its claim/,
    ],
    [
      'the clean bar negated',
      rewriteOnce('winning is at or above 90%', 'winning is not at or above 90%'),
      /says "not" outside its claim/,
    ],
    [
      'the two-times form said never to understate',
      rewriteOnce('The two-times form understates', 'The two-times form never understates'),
      /read 1 ruleDirections claims/,
    ],
  ];
  for (const [name, mutate, expected] of mutants) {
    const copy = shipped();
    mutate(copy);
    const found = glossaryProblems(copy).problems;
    assert.ok(
      found.some((one) => expected.test(one)),
      `${name} was not reported: ${JSON.stringify(found)}`,
    );
  }
  console.log(
    `      proved (exhaustive over the bundled glossary sentences of the read shapes: ${JSON.stringify(tally)})`,
  );
});

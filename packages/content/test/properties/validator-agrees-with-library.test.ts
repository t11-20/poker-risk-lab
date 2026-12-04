/**
 * The validator should refuse exactly what downstream cannot use. A calculation the library throws on
 * ships as a 500 for the learner and one it refuses but could compute is lost content; two options that
 * read the same leave one unanswerable. Calculations stay inside the validator's declared bounds, so a
 * disagreement is a semantic gap, not a range check. `outs` and `equity` take cards and are left to
 * cards-and-ranges.test.ts. Labels: property-tested (cases and seed printed below).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LiveCalculation } from '@prl/contracts';
import {
  evOfCall,
  evOfSemiBluff,
  icmEquity,
  potOdds,
  projectResults,
  riskOfRuin,
  ruleOf24,
  stackToPotRatio,
} from '@prl/poker-math';
import { collectContentProblems, type RawContent } from '../../src/index.ts';

const SEED = 20261204;
const CASES_PER_KIND = 600;

function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A third of draws land on a bound or next to it, where refusals live. */
function integer(next: () => number, min: number, max: number): number {
  const edges = [min, min + 1, max, max - 1, 0, 1].filter((value) => value >= min && value <= max);
  if (next() < 0.35) return edges[Math.floor(next() * edges.length)] as number;
  if (next() < 0.5) return min + Math.floor(next() * Math.min(60, max - min + 1));
  return min + Math.floor(next() * (max - min + 1));
}

function real(next: () => number, min: number, max: number): number {
  const edges = [min, max, 0].filter((value) => value >= min && value <= max);
  if (next() < 0.3) return edges[Math.floor(next() * edges.length)] as number;
  return min + next() * (max - min);
}

const GENERATORS: Readonly<Record<string, (next: () => number) => LiveCalculation>> = {
  potOdds: (next) => ({ kind: 'potOdds', pot: integer(next, 0, 1e7), toCall: integer(next, 0, 1e7) }),
  ruleOf24: (next) => ({ kind: 'ruleOf24', outs: integer(next, 0, 47), cardsToCome: next() < 0.5 ? 1 : 2 }),
  callEv: (next) => ({
    kind: 'callEv',
    pot: integer(next, 0, 1e7),
    toCall: integer(next, 0, 1e7),
    equity: real(next, 0, 1),
  }),
  foldEquity: (next) => ({
    kind: 'foldEquity',
    pot: integer(next, 0, 1e7),
    betSize: integer(next, 0, 1e7),
    foldProbability: real(next, 0, 1),
    equityWhenCalled: real(next, 0, 1),
  }),
  spr: (next) => ({ kind: 'spr', effectiveStack: integer(next, 0, 1e7), pot: integer(next, 1, 1e7) }),
  variance: (next) => ({
    kind: 'variance',
    winRateBbPer100: real(next, -200, 200),
    standardDeviationBbPer100: real(next, 0.01, 500),
    hands: integer(next, 1, 1e8),
  }),
  riskOfRuin: (next) => ({
    kind: 'riskOfRuin',
    bankrollBb: next() < 0.2 ? 0 : real(next, 0, 1e6),
    winRateBbPer100: real(next, -200, 200),
    standardDeviationBbPer100: real(next, 0.01, 500),
  }),
  icm: (next) => {
    const players = 2 + Math.floor(next() * 8);
    const broke = next() < 0.15;
    const stacks = Array.from({ length: players }, () => (broke ? 0 : integer(next, 0, 1e7)));
    const paid = Math.floor(next() * (players + 1));
    return { kind: 'icm', stacks, payouts: Array.from({ length: paid }, () => integer(next, 0, 1e7)) };
  },
};

/** The same calls the API's closed-form table makes for each kind. */
function libraryComputes(c: LiveCalculation): boolean {
  try {
    switch (c.kind) {
      case 'potOdds':
        potOdds(c.pot, c.toCall);
        break;
      case 'ruleOf24':
        ruleOf24(c.outs, c.cardsToCome);
        break;
      case 'callEv':
        evOfCall({ pot: c.pot, toCall: c.toCall, equity: c.equity });
        break;
      case 'foldEquity':
        evOfSemiBluff({
          pot: c.pot,
          betSize: c.betSize,
          foldProbability: c.foldProbability,
          equityWhenCalled: c.equityWhenCalled,
        });
        break;
      case 'spr':
        stackToPotRatio(c.effectiveStack, c.pot);
        break;
      case 'variance':
        projectResults({
          hands: c.hands,
          winRateBbPer100: c.winRateBbPer100,
          standardDeviationBbPer100: c.standardDeviationBbPer100,
        });
        break;
      case 'riskOfRuin':
        riskOfRuin({
          bankrollBb: c.bankrollBb,
          winRateBbPer100: c.winRateBbPer100,
          standardDeviationBbPer100: c.standardDeviationBbPer100,
        });
        break;
      case 'icm':
        icmEquity(c.stacks, c.payouts);
        break;
      default:
        throw new Error(`no library call for ${c.kind}`);
    }
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('no library call')) throw error;
    return false;
  }
}

function oneQuestion(question: Record<string, unknown>): RawContent {
  return {
    version: 'property',
    lessons: [],
    scenarios: [],
    glossary: [],
    quizzes: [
      {
        id: 'property-quiz',
        title: 'Property quiz',
        topic: 'pot-odds-and-ev',
        reviewAdvice: 'Generated for a property test.',
        questions: [
          { id: 'property-q', prompt: 'A generated question.', explanation: 'Generated.', ...question },
        ],
      },
    ],
  };
}

test('a closed-form calculation is accepted exactly when the library computes it', () => {
  const next = rng(SEED);
  const tally: Record<string, { accepted: number; refused: number }> = {};
  const clauses = new Map<string, number>();
  for (const [kind, generate] of Object.entries(GENERATORS)) {
    tally[kind] = { accepted: 0, refused: 0 };
    for (let index = 0; index < CASES_PER_KIND; index += 1) {
      const calculation = generate(next);
      const problems = collectContentProblems(
        oneQuestion({ kind: 'numeric', calculation, field: 'any', unit: 'percent', tolerance: 1 }),
      );
      const computes = libraryComputes(calculation);
      assert.equal(
        problems.length === 0,
        computes,
        `seed ${SEED}, ${JSON.stringify(calculation)}: library ${computes ? 'computes' : 'refuses'}, ` +
          `validator says ${problems.length === 0 ? 'nothing' : problems.join('; ')}`,
      );
      (tally[kind] as { accepted: number; refused: number })[computes ? 'accepted' : 'refused'] += 1;
      for (const problem of problems) {
        const clause = `${kind}.${/\.calculation\.(\w+)/u.exec(problem)?.[1] ?? '?'}`;
        clauses.set(clause, (clauses.get(clause) ?? 0) + 1);
      }
    }
  }
  console.log(`      seed ${SEED}, ${CASES_PER_KIND} cases per kind: ${JSON.stringify(tally)}`);
  console.log(`      refusals by clause: ${JSON.stringify(Object.fromEntries(clauses))}`);
  for (const [kind, { accepted }] of Object.entries(tally)) {
    assert.ok(accepted >= CASES_PER_KIND / 3, `${kind}: only ${accepted} accepted cases reached the library`);
  }
  // Each refusal the library makes inside the validator's bounds must be reached, clause by clause.
  for (const clause of [
    'ruleOf24.outs',
    'foldEquity.betSize',
    'riskOfRuin.bankrollBb',
    'icm.payouts',
    'icm.stacks',
  ]) {
    const reached = clauses.get(clause) ?? 0;
    assert.ok(reached >= 30, `${clause}: only ${reached} cases reached its refusal`);
  }
});

/** Pairwise over words, upper-cased: a different route from the validator's normalised map key. */
function sameOption(a: string, b: string): boolean {
  const words = (text: string): string => text.split(/\s+/u).filter(Boolean).join(' ').toUpperCase();
  return words(a) === words(b);
}

test('a multiple-choice question is refused exactly when two options read the same', () => {
  const next = rng(SEED + 1);
  const stems = ['Call', 'Fold', 'Raise to 3x', 'Two pair'];
  const variant = (stem: string): string => {
    const cased = next() < 0.3 ? stem.toLowerCase() : next() < 0.2 ? stem.toUpperCase() : stem;
    const spaced = next() < 0.3 ? cased.replace(' ', '   ') : cased;
    return next() < 0.2 ? ` ${spaced}\t` : spaced;
  };
  let repeated = 0;
  let distinct = 0;
  for (let index = 0; index < 2000; index += 1) {
    const count = 2 + Math.floor(next() * 5);
    const options = Array.from({ length: count }, () =>
      variant(stems[Math.floor(next() * stems.length)] as string),
    );
    const problems = collectContentProblems(
      oneQuestion({ kind: 'multipleChoice', options, correctIndex: 0 }),
    );
    const repeats = options.some((option, i) =>
      options.slice(0, i).some((earlier) => sameOption(earlier, option)),
    );
    assert.equal(
      problems.length > 0,
      repeats,
      `seed ${SEED + 1}, ${JSON.stringify(options)}: ${problems.join('; ')}`,
    );
    if (repeats) repeated += 1;
    else distinct += 1;
  }
  console.log(`      seed ${SEED + 1}: ${repeated} with a repeat, ${distinct} distinct`);
  assert.ok(
    repeated >= 200 && distinct >= 200,
    `too few of one side: ${repeated} repeated, ${distinct} distinct`,
  );
});

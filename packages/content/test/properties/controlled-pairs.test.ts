/**
 * Property P12: a scenario that says its companion changes "only" one thing is compared with that
 * companion on every field. Companions are scenarios dealing hero the same cards on the same board. A claim
 * names a family of fields that may differ; anything outside it that differs makes the claim false. A bet
 * moves its bettor's chips from behind into the street without changing what they started it with, so
 * stacks are judged by street-start chips. The pot before the street is neither depth nor price: with the
 * bet fixed it moves both the price and the stack-to-pot ratio. Every string in the scenario is read for
 * claims.
 * The prose, `topic`, `difficulty`, `expectedInsight` and `glossaryTerms` describe the lesson, not the spot,
 * and may differ under any claim. Seat claims are not read here (see the report).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ContentBundle, RangeSpec, Scenario, ScenarioSeat } from '@prl/contracts';
import { content } from '../../src/index.ts';
import { expandRange } from './oracle.ts';

type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> };
type Aspect =
  | 'range'
  | 'profile'
  | 'depth'
  | 'price'
  | 'pot'
  | 'action on the street'
  | 'seat'
  | 'street'
  | 'blinds'
  | 'button'
  | 'deal'
  | 'opponent response'
  | 'actions evaluated'
  | 'players';

/** What a claim of each family allows to differ. */
const FAMILIES: readonly { family: string; words: RegExp; allows: readonly Aspect[] }[] = [
  { family: 'depth', words: /\b(?:depth|money behind|stacks?)\b/u, allows: ['depth'] },
  { family: 'price', words: /\b(?:price|size of the bet|bet size)\b/u, allows: ['price'] },
  {
    family: 'range',
    words: /\b(?:range|knowledge of the opponent's hand)\b/u,
    allows: ['range', 'profile'],
  },
];

const heroOf = (scenario: Scenario): string =>
  scenario.seats.find((seat) => seat.isHero === true)?.holeCards ?? '';

const streetStart = (scenario: Scenario, seat: ScenarioSeat): number =>
  seat.stack + (scenario.committedThisStreet?.[seat.seat] ?? 0);

function combosOf(spec: RangeSpec): string {
  if (spec.kind === 'exact') return `exactly ${spec.cards}`;
  if (spec.kind === 'topPercent') return `top ${spec.percent}%`;
  return expandRange(spec.notation, [])
    .map((combo) => [...combo].sort((a, b) => a - b).join('.'))
    .sort()
    .join(' ');
}

/**
 * Every field, by what a difference in it changes. A mapped type over every key, so a field added to
 * `Scenario` does not compile until it is placed here. `seats` is split per seat below.
 */
const FIELD: { readonly [K in keyof Scenario]-?: Aspect | 'lesson' | 'seats' | 'chips' } = {
  id: 'lesson',
  title: 'lesson',
  topic: 'lesson',
  difficulty: 'lesson',
  question: 'lesson',
  facingAction: 'lesson',
  assumptions: 'lesson',
  reasoning: 'lesson',
  expectedInsight: 'lesson',
  commonMistakes: 'lesson',
  glossaryTerms: 'lesson',
  smallBlind: 'blinds',
  bigBlind: 'blinds',
  ante: 'blinds',
  buttonSeat: 'button',
  seats: 'seats',
  board: 'deal',
  potBeforeStreet: 'pot',
  committedThisStreet: 'chips',
  street: 'street',
  toCall: 'price',
  opponentRange: 'range',
  wholeRangeContinues: 'opponent response',
  assumedFoldEquity: 'opponent response',
  actionsSetAside: 'actions evaluated',
  beyondTheCount: 'actions evaluated',
};

/** A seat field's aspect, which for the label and cards depends on whose seat it is. */
const SEAT_FIELD: {
  readonly [K in keyof ScenarioSeat]-?: Aspect | 'chips' | ((seat: ScenarioSeat) => Aspect);
} = {
  seat: 'players',
  isHero: 'seat',
  folded: 'players',
  // Read as street-start chips and committedThisStreet, which between them explain it.
  stack: 'chips',
  label: (seat) => (seat.isHero === true ? 'seat' : 'profile'),
  // Hero's cards are the same in both by construction, so a difference here means hero moved seat.
  holeCards: (seat) => (seat.isHero === true ? 'seat' : 'profile'),
  profile: 'profile',
};

const committed = (scenario: Scenario, seat: number): number => scenario.committedThisStreet?.[seat] ?? 0;

/**
 * Every seat holding the street's largest commitment, hero included. A price claim resizes that bet only when
 * the same seats hold it on both sides and hero is not one: a tie broken by a raise is new action.
 */
function leaders(scenario: Scenario): Set<number> {
  const top = Math.max(0, ...scenario.seats.map((seat) => committed(scenario, seat.seat)));
  return new Set(
    scenario.seats
      .filter((seat) => top > 0 && committed(scenario, seat.seat) === top)
      .map((seat) => seat.seat),
  );
}

function bettors(a: Scenario, b: Scenario): Set<number> {
  const [left, right] = [leaders(a), leaders(b)];
  const hero = a.seats.find((seat) => seat.isHero === true)?.seat;
  const sameSeats = left.size === right.size && [...left].every((seat) => right.has(seat));
  return sameSeats && (hero === undefined || !left.has(hero)) ? left : new Set();
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** The aspects in which two companions differ, read off every field rather than the prose. */
function differences(a: Scenario, b: Scenario): Set<Aspect> {
  const found = new Set<Aspect>();
  for (const key of Object.keys(FIELD) as (keyof Scenario)[]) {
    const aspect = FIELD[key];
    if (aspect === 'lesson' || aspect === 'seats' || aspect === 'chips') continue;
    const differs =
      key === 'opponentRange'
        ? combosOf(a.opponentRange) !== combosOf(b.opponentRange)
        : key === 'ante'
          ? (a.ante ?? 0) !== (b.ante ?? 0)
          : !same(a[key], b[key]);
    if (differs) found.add(aspect);
  }
  const bettorSeats = bettors(a, b);
  const seatNumbers = new Set([...a.seats, ...b.seats].map((seat) => seat.seat));
  for (const number of seatNumbers) {
    const left = a.seats.find((seat) => seat.seat === number);
    const right = b.seats.find((seat) => seat.seat === number);
    if (left === undefined || right === undefined) {
      found.add('players');
      continue;
    }
    if (streetStart(a, left) !== streetStart(b, right)) found.add('depth');
    if (committed(a, number) !== committed(b, number)) {
      found.add(bettorSeats.has(number) ? 'price' : 'action on the street');
    }
    for (const key of Object.keys(SEAT_FIELD) as (keyof ScenarioSeat)[]) {
      const rule = SEAT_FIELD[key];
      if (rule === 'chips' || same(left[key], right[key])) continue;
      for (const seat of [left, right]) found.add(typeof rule === 'function' ? rule(seat) : rule);
    }
  }
  return found;
}

/** Keys present on a scenario or seat that the tables above do not place. */
function unplaced(scenario: Scenario): string[] {
  return [
    ...Object.keys(scenario).filter((key) => !Object.hasOwn(FIELD, key)),
    ...scenario.seats.flatMap((seat) =>
      Object.keys(seat)
        .filter((key) => !Object.hasOwn(SEAT_FIELD, key))
        .map((key) => `seats[].${key}`),
    ),
  ].map((key) => `${scenario.id}.${key}`);
}

/** Every string anywhere in the scenario, with where it was found. */
function stringsOf(value: unknown, path: string): [string, string][] {
  if (typeof value === 'string') return [[path, value]];
  if (Array.isArray(value)) return value.flatMap((item, index) => stringsOf(item, `${path}[${index}]`));
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([key, item]) =>
      stringsOf(item, path === '' ? key : `${path}.${key}`),
    );
  }
  return [];
}

interface Claim {
  readonly scenario: string;
  readonly companion: string;
  readonly family: string;
  readonly field: string;
  readonly sentence: string;
}

/** A sentence that says only one thing changed: the words of a family within ten words after "only". */
function claimsOf(scenario: Scenario, companion: Scenario): Claim[] {
  const claims: Claim[] = [];
  for (const [field, text] of stringsOf(scenario, '')) {
    for (const sentence of text.split(/(?<=[.!?])\s+/u)) {
      if (/\bnot (?:the )?only\b/u.test(sentence)) continue;
      if (!/\b(?:chang\w*|differs?|moved|removed|identical|same)\b/u.test(sentence)) continue;
      const after = /\bonly\b((?:\W+\w[\w']*){1,10})/u.exec(sentence)?.[1] ?? '';
      for (const { family, words } of FAMILIES) {
        if (words.test(after))
          claims.push({ scenario: scenario.id, companion: companion.id, family, field, sentence });
      }
    }
  }
  return claims;
}

function companionsOf(bundle: ContentBundle): [Scenario, Scenario][] {
  const byDeal = new Map<string, Scenario[]>();
  for (const scenario of bundle.scenarios) {
    const key = `${heroOf(scenario)}|${scenario.board}`;
    byDeal.set(key, [...(byDeal.get(key) ?? []), scenario]);
  }
  const pairs: [Scenario, Scenario][] = [];
  for (const group of byDeal.values()) {
    for (let i = 0; i < group.length; i += 1) {
      for (let j = i + 1; j < group.length; j += 1) pairs.push([group[i] as Scenario, group[j] as Scenario]);
    }
  }
  return pairs;
}

function isolationProblems(bundle: ContentBundle): {
  problems: string[];
  pairs: number;
  claims: number;
  fields: Set<string>;
} {
  const problems = bundle.scenarios.flatMap(unplaced).map((key) => `no aspect for ${key}`);
  let claims = 0;
  const fields = new Set<string>();
  const pairs = companionsOf(bundle);
  for (const [a, b] of pairs) {
    const differ = differences(a, b);
    for (const claim of [...claimsOf(a, b), ...claimsOf(b, a)]) {
      claims += 1;
      fields.add(claim.field.replace(/\[\d+\]/gu, ''));
      const allows = FAMILIES.find((one) => one.family === claim.family)?.allows ?? [];
      const outside = [...differ].filter((aspect) => !allows.includes(aspect));
      if (outside.length > 0) {
        problems.push(
          `${claim.scenario}: says only the ${claim.family} changes against ${claim.companion}, ` +
            `but the ${outside.join(' and ')} ${outside.length === 1 ? 'differs' : 'differ'} ` +
            `(${claim.field}): "${claim.sentence}"`,
        );
      }
    }
  }
  return { problems, pairs: pairs.length, claims, fields };
}

const shipped = (): Mutable<ContentBundle> => structuredClone(content()) as Mutable<ContentBundle>;

function scenarioIn(bundle: Mutable<ContentBundle>, id: string): Mutable<Scenario> {
  const found = bundle.scenarios.find((one) => one.id === id);
  assert.ok(found !== undefined, `no scenario "${id}"`);
  return found;
}

test("P12: under a sentence of an \"only <depth, price or range word>\" shape, anywhere in a scenario, every field of the spot equals its companion's except: for a price claim, toCall, the committedThisStreet of the seats holding the street's largest commitment, when the same seats hold it on both sides and hero is not among them, and the stack behind of a seat whose street-start chips (stack + committedThisStreet) are unchanged, so potBeforeStreet, the street-start chips of every seat and the committedThisStreet of hero and of every other seat are equal; for a depth claim, the street-start chips of any seat, so potBeforeStreet, toCall and the committedThisStreet of every seat are equal; for a range claim, opponentRange, every profile and the opponents' labels and hole cards; committedThisStreet is compared seat by seat and ante as a number, a missing entry read as 0, and the lesson fields named in the header may differ under any claim (proved (exhaustive over every such sentence in every string of every shipped pair of scenarios dealing hero the same cards on the same board))", () => {
  const { problems, pairs, claims, fields } = isolationProblems(content());
  assert.deepEqual(problems, []);
  assert.ok(pairs >= 5, `companion pairs read: ${pairs}, floor 5`);
  assert.ok(claims >= 5, `isolation claims read: ${claims}, floor 5`);
  assert.ok(fields.has('opponentRange.label'), `fields a claim was read from: ${[...fields].join(', ')}`);

  const appended = (id: string, text: string) => (bundle: Mutable<ContentBundle>) => {
    const scenario = scenarioIn(bundle, id);
    scenario.reasoning = `${scenario.reasoning} ${text}`;
  };
  const depthPair = (deepen: (deep: Mutable<Scenario>) => void) => (bundle: Mutable<ContentBundle>) => {
    const shallow = structuredClone(scenarioIn(bundle, 'eq-flush-draw-turn-small-bet'));
    for (const seat of shallow.seats) if (seat.isHero === true) seat.holeCards = 'QhTh';
    const deep = structuredClone(shallow);
    shallow.id = 'control-shallow';
    deep.id = 'control-deep';
    deepen(deep);
    deep.reasoning = `${deep.reasoning} The two spots differ in only the depth.`;
    assert.equal(claimsOf(deep, shallow).length, 1, 'the depth claim is read');
    bundle.scenarios.push(shallow, deep);
  };
  const controls: [string, (bundle: Mutable<ContentBundle>) => void, RegExp | null][] = [
    [
      'b9ad2fd235a9: the deep SPR spot said to change only the depth',
      appended(
        'rk-low-spr-commit-top-pair',
        'The next scenario keeps the hand and the board identical while changing only the depth.',
      ),
      /rk-low-spr-commit-top-pair: says only the depth changes .* but the (?:pot and )?price and range (?:and action on the street )?differ/u,
    ],
    [
      'b9ad2fd235a9: only the money behind it differs',
      appended(
        'rk-high-spr-same-top-pair',
        'Ace-king on this flop is the same hand at both depths; only the money behind it differs.',
      ),
      /rk-high-spr-same-top-pair: says only the depth changes .* but the (?:pot and )?price and range (?:and action on the street )?differ/u,
    ],
    [
      'a range pair said to change only the price',
      appended('eq-second-pair-vs-narrow-range', 'The hand is the same in both; only the price moved.'),
      /says only the price changes .* the range and profile differ/u,
    ],
    [
      'a range label on a range pair saying only the price changes',
      (bundle) => {
        const range = scenarioIn(bundle, 'eq-second-pair-vs-narrow-range').opponentRange;
        assert.ok(range.kind === 'notation');
        range.label = 'a narrow range, held so that only the price changes';
      },
      /says only the price changes .* the range and profile differ \(opponentRange\.label\)/u,
    ],
    [
      'doubled blinds on a pair that says only the range differs',
      (bundle) => {
        const scenario = scenarioIn(bundle, 'eq-second-pair-vs-narrow-range');
        scenario.smallBlind *= 2;
        scenario.bigBlind *= 2;
      },
      /eq-second-pair-vs-narrow-range: says only the range changes .* but the blinds differs/u,
    ],
    [
      'a fold-equity assumption on one side of a pair that says only the range differs',
      (bundle) => {
        scenarioIn(bundle, 'eq-second-pair-vs-wide-range').assumedFoldEquity = 0.3;
      },
      /says only the range changes .* but the opponent response differs/u,
    ],
    [
      'hero ten times deeper on a pair that says only the price changes',
      (bundle) => {
        const hero = scenarioIn(bundle, 'eq-flush-draw-turn-overbet').seats.find((seat) => seat.isHero);
        assert.ok(hero !== undefined);
        hero.stack = 5000;
      },
      /eq-flush-draw-turn-overbet: says only the price changes .* but the depth differs/u,
    ],
    [
      'a bigger pot on a pair that says only the price changes',
      (bundle) => {
        scenarioIn(bundle, 'eq-flush-draw-turn-overbet').potBeforeStreet = 600;
      },
      /eq-flush-draw-turn-overbet: says only the price changes .* but the pot differs/u,
    ],
    [
      'the bettor started the street deeper, stack behind unchanged, on a pair that says only the price changes',
      (bundle) => {
        const bettor = scenarioIn(bundle, 'eq-flush-draw-turn-overbet').seats.find((seat) => seat.seat === 5);
        assert.ok(bettor !== undefined);
        bettor.stack = 475;
      },
      /eq-flush-draw-turn-overbet: says only the price changes .* but the depth differs/u,
    ],
    [
      'a pair whose bet differs said to change only the depth',
      appended('eq-flush-draw-turn-overbet', 'The two spots differ in only the depth.'),
      /eq-flush-draw-turn-overbet: says only the depth changes .* but the price differs/u,
    ],
    [
      'a field no table places',
      (bundle) => {
        Object.assign(scenarioIn(bundle, 'eq-second-pair-vs-wide-range'), { timeBank: 30 });
      },
      /no aspect for eq-second-pair-vs-wide-range\.timeBank/u,
    ],
    [
      'control that must pass: a range pair said to change only the range',
      appended('eq-second-pair-vs-wide-range', 'The board is identical; only the range differs.'),
      null,
    ],
    [
      'pot and stacks doubled with the bet fixed, said to change only the depth: 25 to call into 170 becomes 25 into 290',
      depthPair((deep) => {
        deep.potBeforeStreet *= 2;
        deep.facingAction = 'The button bets 25 into a pot of 240.';
        for (const seat of deep.seats) seat.stack *= 2;
      }),
      /control-deep: says only the depth changes .* but the pot differs/u,
    ],
    [
      'hero bets 60 and the button raises to 240, against a plain 25 bet, said to change only the price',
      (bundle) => {
        const raised = scenarioIn(bundle, 'eq-flush-draw-turn-overbet');
        const hero = raised.seats.find((seat) => seat.isHero === true);
        assert.ok(hero !== undefined);
        hero.stack = 440;
        raised.committedThisStreet = { [hero.seat]: 60, 5: 240 };
        raised.toCall = 180;
      },
      /eq-flush-draw-turn-overbet: says only the price changes .* but the action on the street differs/u,
    ],
    [
      'an overcall in front of hero on one side only, said to change only the price',
      (bundle) => {
        for (const id of ['eq-flush-draw-turn-small-bet', 'eq-flush-draw-turn-overbet']) {
          scenarioIn(bundle, id).seats.push({ seat: 0, label: 'SB', stack: 500, profile: 'calling-station' });
        }
        const overcalled = scenarioIn(bundle, 'eq-flush-draw-turn-overbet');
        overcalled.committedThisStreet = { 0: 240, 5: 240 };
        const caller = overcalled.seats.find((seat) => seat.seat === 0);
        assert.ok(caller !== undefined);
        caller.stack = 260;
      },
      /eq-flush-draw-turn-overbet: says only the price changes .* but the action on the street differs/u,
    ],
    [
      'hero has matched the bet on both sides, said to change only the price: hero is never the bettor',
      (bundle) => {
        for (const [id, bet] of [
          ['eq-flush-draw-turn-small-bet', 25],
          ['eq-flush-draw-turn-overbet', 240],
        ] as const) {
          const scenario = scenarioIn(bundle, id);
          const hero = scenario.seats.find((seat) => seat.isHero === true);
          assert.ok(hero !== undefined);
          hero.stack = 500 - bet;
          scenario.committedThisStreet = { [hero.seat]: bet, 5: bet };
          scenario.toCall = 0;
        }
      },
      /eq-flush-draw-turn-overbet: says only the price changes .* but the action on the street differs/u,
    ],
    [
      'a third seat that called the bet raises it on the other side, said to change only the price: a tie broken by a raise',
      (bundle) => {
        for (const [id, own, top] of [
          ['eq-flush-draw-turn-small-bet', 25, 25],
          ['eq-flush-draw-turn-overbet', 25, 240],
        ] as const) {
          const scenario = scenarioIn(bundle, id);
          scenario.seats.push({ seat: 0, label: 'SB', stack: 500 - own, profile: 'calling-station' });
          scenario.committedThisStreet = { 0: own, 5: top };
        }
      },
      /eq-flush-draw-turn-overbet: says only the price changes .* but the action on the street differs/u,
    ],
    [
      'hero leads 60 and the button calls on one side and raises to 240 on the other, said to change only the price',
      (bundle) => {
        for (const [id, top] of [
          ['eq-flush-draw-turn-small-bet', 60],
          ['eq-flush-draw-turn-overbet', 240],
        ] as const) {
          const scenario = scenarioIn(bundle, id);
          const hero = scenario.seats.find((seat) => seat.isHero === true);
          const button = scenario.seats.find((seat) => seat.seat === 5);
          assert.ok(hero !== undefined && button !== undefined);
          hero.stack = 440;
          button.stack = 500 - top;
          scenario.committedThisStreet = { [hero.seat]: 60, 5: top };
          scenario.toCall = top - 60;
        }
      },
      /eq-flush-draw-turn-overbet: says only the price changes .* but the action on the street differs/u,
    ],
    [
      'control that must pass: a bet and its call resized together, said to change only the price',
      (bundle) => {
        for (const [id, top] of [
          ['eq-flush-draw-turn-small-bet', 25],
          ['eq-flush-draw-turn-overbet', 240],
        ] as const) {
          const scenario = scenarioIn(bundle, id);
          scenario.seats.push({ seat: 0, label: 'SB', stack: 500 - top, profile: 'calling-station' });
          scenario.committedThisStreet = { 0: top, 5: top };
        }
      },
      null,
    ],
    [
      'control that must pass: an explicit ante of 0 on one side of a pair that says only the price changes',
      (bundle) => {
        scenarioIn(bundle, 'eq-flush-draw-turn-overbet').ante = 0;
      },
      null,
    ],
    [
      'control that must pass: every seat 500 deeper at the start of the street, pot and bet fixed, said to change only the depth',
      depthPair((deep) => {
        for (const seat of deep.seats) seat.stack += 500;
      }),
      null,
    ],
    [
      'control that must pass: a zero committedThisStreet entry on one side of a pair that says only the range differs',
      (bundle) => {
        const scenario = scenarioIn(bundle, 'eq-second-pair-vs-narrow-range');
        scenario.committedThisStreet = { ...scenario.committedThisStreet, 5: 0 };
      },
      null,
    ],
    [
      'control that must pass: the claim negated',
      appended('rk-low-spr-commit-top-pair', 'The depth changes, but it is not the only thing that differs.'),
      null,
    ],
  ];
  for (const [label, mutate, expected] of controls) {
    const bundle = shipped();
    mutate(bundle);
    const found = isolationProblems(bundle);
    if (expected === null) assert.deepEqual(found.problems, [], label);
    else {
      assert.ok(
        found.problems.some((problem) => expected.test(problem)),
        `${label}: ${JSON.stringify(found.problems)}`,
      );
    }
  }
});

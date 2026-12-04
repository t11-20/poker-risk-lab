/**
 * Property P12: a scenario that says its companion changes "only" one thing is compared with that
 * companion field by field. Companions are scenarios dealing hero the same cards on the same board. A claim
 * names a family of things that may move together (more chips behind also moves the price); anything
 * outside the family that differs makes the claim false. Seat claims are not read here (see the report).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ContentBundle, RangeSpec, Scenario } from '@prl/contracts';
import { content } from '../../src/index.ts';
import { expandRange } from './oracle.ts';

type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> };
type Aspect = 'range' | 'profile' | 'depth' | 'price' | 'seat' | 'street';

/** What a claim of each family allows to differ. Depth and price move each other's chips. */
const FAMILIES: readonly { family: string; words: RegExp; allows: readonly Aspect[] }[] = [
  { family: 'depth', words: /\b(?:depth|money behind|stacks?)\b/u, allows: ['depth', 'price'] },
  { family: 'price', words: /\b(?:price|size of the bet|bet size)\b/u, allows: ['price', 'depth'] },
  {
    family: 'range',
    words: /\b(?:range|knowledge of the opponent's hand)\b/u,
    allows: ['range', 'profile'],
  },
];

const heroOf = (scenario: Scenario): string =>
  scenario.seats.find((seat) => seat.isHero === true)?.holeCards ?? '';

function combosOf(spec: RangeSpec): string {
  if (spec.kind === 'exact') return `exactly ${spec.cards}`;
  if (spec.kind === 'topPercent') return `top ${spec.percent}%`;
  return expandRange(spec.notation, [])
    .map((combo) => [...combo].sort((a, b) => a - b).join('.'))
    .sort()
    .join(' ');
}

/** The aspects in which two companions differ, read off the fields rather than the prose. */
function differences(a: Scenario, b: Scenario): Set<Aspect> {
  const found = new Set<Aspect>();
  if (combosOf(a.opponentRange) !== combosOf(b.opponentRange)) found.add('range');
  const villains = (scenario: Scenario): string =>
    scenario.seats
      .filter((seat) => seat.isHero !== true && seat.folded !== true)
      .map((seat) => `${seat.label}:${seat.profile ?? ''}:${seat.holeCards ?? ''}`)
      .join(',');
  if (villains(a) !== villains(b)) found.add('profile');
  const chips = (scenario: Scenario): string =>
    `${scenario.potBeforeStreet}|${scenario.seats.map((seat) => `${seat.seat}:${seat.stack}`).join(',')}`;
  if (chips(a) !== chips(b)) found.add('depth');
  const price = (scenario: Scenario): string =>
    `${scenario.toCall}|${JSON.stringify(scenario.committedThisStreet ?? {})}`;
  if (price(a) !== price(b)) found.add('price');
  const heroSeat = (scenario: Scenario): string =>
    scenario.seats.find((seat) => seat.isHero === true)?.label ?? '';
  if (heroSeat(a) !== heroSeat(b)) found.add('seat');
  if (a.street !== b.street) found.add('street');
  return found;
}

interface Claim {
  readonly scenario: string;
  readonly companion: string;
  readonly family: string;
  readonly sentence: string;
}

/** A sentence that says only one thing changed: the words of a family within ten words after "only". */
function claimsOf(scenario: Scenario, companion: Scenario): Claim[] {
  const prose = [scenario.question, scenario.reasoning, ...scenario.assumptions, ...scenario.commonMistakes];
  const claims: Claim[] = [];
  for (const sentence of prose.flatMap((text) => text.split(/(?<=[.!?])\s+/u))) {
    if (/\bnot (?:the )?only\b/u.test(sentence)) continue;
    if (!/\b(?:chang\w*|differs?|moved|removed|identical|same)\b/u.test(sentence)) continue;
    const after = /\bonly\b((?:\W+\w[\w']*){1,10})/u.exec(sentence)?.[1] ?? '';
    for (const { family, words } of FAMILIES) {
      if (words.test(after))
        claims.push({ scenario: scenario.id, companion: companion.id, family, sentence });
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

function isolationProblems(bundle: ContentBundle): { problems: string[]; pairs: number; claims: number } {
  const problems: string[] = [];
  let claims = 0;
  const pairs = companionsOf(bundle);
  for (const [a, b] of pairs) {
    const differ = differences(a, b);
    for (const claim of [...claimsOf(a, b), ...claimsOf(b, a)]) {
      claims += 1;
      const allows = FAMILIES.find((one) => one.family === claim.family)?.allows ?? [];
      const outside = [...differ].filter((aspect) => !allows.includes(aspect));
      if (outside.length > 0) {
        problems.push(
          `${claim.scenario}: says only the ${claim.family} changes against ${claim.companion}, ` +
            `but the ${outside.join(' and ')} ${outside.length === 1 ? 'differs' : 'differ'}: "${claim.sentence}"`,
        );
      }
    }
  }
  return { problems, pairs: pairs.length, claims };
}

const shipped = (): Mutable<ContentBundle> => structuredClone(content()) as Mutable<ContentBundle>;

function scenarioIn(bundle: Mutable<ContentBundle>, id: string): Mutable<Scenario> {
  const found = bundle.scenarios.find((one) => one.id === id);
  assert.ok(found !== undefined, `no scenario "${id}"`);
  return found;
}

test('P12: a scenario sentence of an "only <depth, price or range word>" shape is true of its companion (proved (exhaustive over every such sentence in every shipped pair of scenarios dealing hero the same cards on the same board))', () => {
  const { problems, pairs, claims } = isolationProblems(content());
  assert.deepEqual(problems, []);
  assert.ok(pairs >= 5, `companion pairs read: ${pairs}, floor 5`);
  assert.ok(claims >= 4, `isolation claims read: ${claims}, floor 4`);

  const appended = (id: string, text: string) => (bundle: Mutable<ContentBundle>) => {
    const scenario = scenarioIn(bundle, id);
    scenario.reasoning = `${scenario.reasoning} ${text}`;
  };
  const controls: [string, (bundle: Mutable<ContentBundle>) => void, RegExp | null][] = [
    [
      'b9ad2fd235a9: the deep SPR spot said to change only the depth',
      appended(
        'rk-low-spr-commit-top-pair',
        'The next scenario keeps the hand and the board identical while changing only the depth.',
      ),
      /rk-low-spr-commit-top-pair: says only the depth changes .* but the range differs/u,
    ],
    [
      'b9ad2fd235a9: only the money behind it differs',
      appended(
        'rk-high-spr-same-top-pair',
        'Ace-king on this flop is the same hand at both depths; only the money behind it differs.',
      ),
      /rk-high-spr-same-top-pair: says only the depth changes .* but the range differs/u,
    ],
    [
      'a range pair said to change only the price',
      appended('eq-second-pair-vs-narrow-range', 'The hand is the same in both; only the price moved.'),
      /says only the price changes .* the range and profile differ/u,
    ],
    [
      'control that must pass: a range pair said to change only the range',
      appended('eq-second-pair-vs-wide-range', 'The board is identical; only the range differs.'),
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

/**
 * Deck, commitment and hidden information, checked against a second implementation. Merkle proofs are
 * rebuilt here with node:crypto, and who may see a card is derived from the deal order and how the hand
 * ended, never from `redactFor` or `cardsHiddenFrom`. Views and events are an allowlist of keys and value
 * shapes, and a twin deck that differs only in unseen cards must reach every recipient unchanged.
 * Nothing here calls `verifyDeckReveal` as an oracle; it is only ever the thing under test.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  COMMITMENT_VERSION,
  commitToDeckOrder,
  type DeckCommitment,
  type DeckReveal,
  type RevealedCard,
  revealEverything,
  verifyDeckReveal,
} from '../../src/commitment.ts';
import { HandStateError, type StartHandOptions, startHand } from '../../src/machine.ts';
import { type PlayerView, type RedactOptions, redactFor, type SeatView } from '../../src/redact.ts';
import {
  createDeterministicRandomForTests,
  createSamplingRandom,
  RandomnessError,
  type RandomSource,
  shuffledDeck,
  shuffleInPlace,
} from '../../src/rng.ts';
import {
  type Action,
  BETTING_STREETS,
  type ForcedBet,
  type HandEvent,
  type HandResult,
  type LegalAction,
  type LoggedAction,
  type Pot,
  type PotAward,
  type SeatIndex,
  type SeatShowdown,
  type TableConfig,
} from '../../src/types.ts';
import { ENDINGS, HAND_SEEDS, handOptions, type PrivacyFrame, pivotFor, playHand } from './deck-generate.ts';

const DECK_IDS = Array.from({ length: 52 }, (_, index) => index);
const DECK_SEED_COUNT = 52;
const DECK_SEED_LABEL = 'seeds 1..52';
const HAND_CASES = HAND_SEEDS.length * ENDINGS.length;
const HAND_SEED_LABEL = `seeds 1..${HAND_SEEDS.length} for each of ${ENDINGS.length} endings`;
const SHUFFLE_SIZES = [2, 3, 4, 5, 6];

function reach(actual: number, floor: number, rule: string): void {
  assert.ok(actual >= floor, `${rule}: reached ${actual}, expected at least ${floor}`);
}

function isPermutationOfDeck(cards: readonly number[]): boolean {
  return cards.length === 52 && cards.toSorted((a, b) => a - b).every((card, index) => card === index);
}

function permutationsOf(items: readonly number[]): number[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, at) =>
    permutationsOf(items.filter((_, other) => other !== at)).map((rest) => [item, ...rest]),
  );
}

test(`a shuffle is uniform over orderings — proved (exhaustive over every draw sequence, ${SHUFFLE_SIZES.join(', ')} items)`, (t) => {
  let leaves = 0;
  for (const size of SHUFFLE_SIZES) {
    const outcomes = new Map<string, number>();
    const weights = new Set<number>();
    let prefix: number[] = [];
    for (;;) {
      const bounds: number[] = [];
      const items = Array.from({ length: size }, (_, index) => index);
      shuffleInPlace(items, {
        kind: 'deterministic-test-only',
        nextInt(bound) {
          assert.ok(Number.isInteger(bound) && bound >= 1, `${size} items: drew from [0, ${bound})`);
          const choice = prefix[bounds.length] ?? 0;
          bounds.push(bound);
          return choice;
        },
        bytes() {
          throw new Error('a shuffle must draw indices, not bytes');
        },
      });
      const used = bounds.map((_, at) => prefix[at] ?? 0);
      weights.add(bounds.reduce((product, bound) => product * bound, 1));
      const key = items.join(',');
      outcomes.set(key, (outcomes.get(key) ?? 0) + 1);
      leaves++;
      let at = used.length - 1;
      while (at >= 0 && (used[at] ?? 0) + 1 >= (bounds[at] ?? 0)) at--;
      if (at < 0) break;
      prefix = [...used.slice(0, at), (used[at] ?? 0) + 1];
    }
    // Every draw sequence is equally likely only if each one asks for the same total number of outcomes.
    assert.equal(weights.size, 1, `${size} items: draw sequences have unequal probabilities`);
    const [weight = 0] = weights;
    const orderings = permutationsOf(Array.from({ length: size }, (_, index) => index));
    const share = weight / orderings.length;
    assert.ok(
      Number.isInteger(share),
      `${size} items: ${weight} draw sequences cannot cover ${orderings.length}`,
    );
    for (const ordering of orderings) {
      assert.equal(outcomes.get(ordering.join(',')), share, `${size} items: ordering ${ordering} is biased`);
    }
    assert.equal(outcomes.size, orderings.length, `${size} items: produced a non-permutation`);
  }
  reach(leaves, 872, 'draw sequences enumerated');
  t.diagnostic(`draw sequences ${leaves}`);
});

test(`shuffles preserve the 52 card IDs and commitments reject invalid decks — property-tested (${DECK_SEED_COUNT} cases, ${DECK_SEED_LABEL})`, (t) => {
  const orders = new Set<string>();
  let refused = 0;
  for (let seed = 1; seed <= DECK_SEED_COUNT; seed++) {
    const expectedBounds = DECK_IDS.slice(1)
      .map((id) => id + 1)
      .reverse();
    const draws: (readonly [bound: number, choice: number])[] = [];
    const random = createDeterministicRandomForTests(seed);
    const deck = shuffledDeck({
      ...random,
      nextInt(bound) {
        const choice = random.nextInt(bound);
        draws.push([bound, choice]);
        return choice;
      },
    });
    assert.ok(isPermutationOfDeck(deck), `seed ${seed}: deck is not a permutation`);
    assert.deepEqual(
      draws.map(([bound]) => bound),
      expectedBounds,
      `seed ${seed}: 52 cards were not drawn like the proved shuffle`,
    );
    // Same bounds are not the same shuffle: undo each swap, last first, to find where every card began.
    const traced = DECK_IDS.map((position) =>
      draws.reduceRight((at, [bound, choice]) => {
        if (at === bound - 1) return choice;
        return at === choice ? bound - 1 : at;
      }, position),
    );
    assert.deepEqual(
      deck,
      traced,
      `seed ${seed}: the deck is not the one its draws swap the sorted deck into`,
    );
    orders.add(deck.join(','));

    const duplicate = [...deck.slice(0, 51), deck[0] ?? -1];
    const unknownCard = [...deck.slice(0, 51), seed % 2 === 0 ? -1 : 52];
    const salts = random.bytes(52 * 32);
    for (const invalid of [duplicate, unknownCard, deck.slice(1)]) {
      assert.throws(() => commitToDeckOrder(`deck-${seed}`, invalid, salts), { name: 'CommitmentError' });
      refused++;
    }
  }
  reach(orders.size, 52, 'distinct permutations');
  reach(refused, 156, 'duplicate, out-of-range and short decks rejected');
  t.diagnostic(`distinct permutations ${orders.size}, invalid decks refused ${refused}`);
});

test('only the sampling source is barred from dealing — proved (exhaustive over the three RandomSource.kind tags)', (t) => {
  const options = handOptions(1, 'checked-down');
  const expectations = {
    csprng: true,
    'deterministic-test-only': true,
    'deterministic-sampling': false,
  } satisfies Record<RandomSource['kind'], boolean>;
  let reached = 0;
  for (const [kind, mayDeal] of Object.entries(expectations) as [RandomSource['kind'], boolean][]) {
    const generator = kind === 'deterministic-sampling' ? createSamplingRandom(1) : options.random;
    let draws = 0;
    const random: RandomSource = {
      ...generator,
      kind,
      nextInt(bound) {
        draws++;
        return generator.nextInt(bound);
      },
      bytes(count) {
        draws++;
        return generator.bytes(count);
      },
    };
    if (mayDeal) {
      assert.equal(shuffledDeck(random).length, 52, kind);
      assert.equal(startHand({ ...options, random }).state.randomSourceKind, kind);
      assert.equal(
        startHand({ ...options, random, fixedDeck: DECK_IDS }).state.randomSourceKind,
        'fixed-deck-scenario',
        kind,
      );
      assert.ok(draws > 0, kind);
    } else {
      assert.equal(generator.kind, kind, 'sampling factory must label its source');
      assert.throws(() => shuffledDeck(generator), RandomnessError, 'seed 1: sampling shuffled a deck');
      assert.throws(() => shuffledDeck(random), RandomnessError, 'seed 1: sampling tag shuffled a deck');
      assert.throws(() => startHand({ ...options, random }), HandStateError, 'seed 1: sampling dealt a hand');
      assert.throws(
        () => startHand({ ...options, random, fixedDeck: DECK_IDS }),
        HandStateError,
        'seed 1: sampling dealt a fixed hand',
      );
      assert.equal(draws, 0, 'sampling must be refused before shuffle draws or salts');
    }
    reached++;
  }
  reach(reached, 3, 'source tags exercised at each entry point');
  t.diagnostic(`source tags ${reached}, entry points per tag 3`);
});

function sha256(...parts: readonly Buffer[]): Buffer {
  return createHash('sha256').update(Buffer.concat(parts)).digest();
}

/**
 * ADR 0004: leaf(i) = SHA-256(0x00 ‖ domain ‖ len(ctx) ‖ ctx ‖ i ‖ salt_i ‖ card_i). The ADR names neither
 * the domain nor any field width: 'prl-deck-v2', UTF-8 context, big-endian uint32 length and position and a
 * one-byte card are read from src/commitment.ts and pinned here, because a browser verifier must match them
 * byte for byte. Padding leaves are never needed: a proof carries them as siblings.
 */
function leaf(context: string, index: number, salt: Buffer, card: number): Buffer {
  const utf8 = Buffer.from(context);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(utf8.length);
  const position = Buffer.alloc(4);
  position.writeUInt32BE(index);
  return sha256(Buffer.of(0), Buffer.from('prl-deck-v2'), length, utf8, position, salt, Buffer.of(card));
}

function branch(left: Buffer, right: Buffer): Buffer {
  return sha256(Buffer.of(1), left, right);
}

/** Hashes a leaf up through however many siblings it carries; bit k of the position picks the side. */
function climb(context: string, entry: RevealedCard): string {
  return entry.proof
    .reduce(
      (child, hex, level) => {
        const sibling = Buffer.from(hex, 'hex');
        return Math.floor(entry.index / 2 ** level) % 2 === 0
          ? branch(child, sibling)
          : branch(sibling, child);
      },
      leaf(context, entry.index, Buffer.from(entry.saltHex, 'hex'), entry.card),
    )
    .toString('hex');
}

/** The root a 64-leaf proof climbs to, or null when it is not 32-byte hex with six siblings. */
function rootFromProof(context: string, entry: RevealedCard): string | null {
  const hashHex = /^[0-9a-f]{64}$/;
  if (entry.proof.length !== 6 || ![entry.saltHex, ...entry.proof].every((part) => hashHex.test(part))) {
    return null;
  }
  return climb(context, entry);
}

function flipByte(hex: string, index: number, bit: number): string {
  const bytes = Buffer.from(hex, 'hex');
  const before = bytes[index];
  assert.ok(before !== undefined);
  bytes[index] = before ^ (1 << bit);
  return bytes.toString('hex');
}

function saltHexAt(salts: Uint8Array, index: number): string {
  return Buffer.from(salts.slice(index * 32, (index + 1) * 32)).toString('hex');
}

test(`Merkle reveals bind the card, position, salt, path and hand — property-tested (${DECK_SEED_COUNT} cases, ${DECK_SEED_LABEL})`, (t) => {
  let proofs = 0;
  let byteFlips = 0;
  let cardChanges = 0;
  let formatChecks = 0;
  for (let seed = 1; seed <= DECK_SEED_COUNT; seed++) {
    const random = createDeterministicRandomForTests(seed);
    const deck = shuffledDeck(random);
    const context = `牌桌:${seed}:hand-♠-${'a'.repeat(seed)}`;
    const salts = random.bytes(52 * 32);
    const { commitment, secret } = commitToDeckOrder(context, deck, salts);
    const full = revealEverything(commitment, secret);
    assert.equal(commitment.context, context, `seed ${seed}: hand context`);
    assert.equal(full.complete, true, `seed ${seed}: full reveal flag`);
    assert.deepEqual(
      full.cards.map(({ index }) => index),
      DECK_IDS,
      `seed ${seed}: full reveal positions`,
    );
    assert.deepEqual(
      verifyDeckReveal(full),
      { ok: true, verifiedIndices: DECK_IDS },
      `seed ${seed}: engine rejected an authentic reveal`,
    );
    for (const entry of full.cards) {
      assert.equal(entry.card, deck[entry.index], `seed ${seed}: card at ${entry.index}`);
      assert.equal(entry.saltHex, saltHexAt(salts, entry.index), `seed ${seed}: salt at ${entry.index}`);
      assert.equal(rootFromProof(context, entry), commitment.root, `seed ${seed}: proof at ${entry.index}`);
      proofs++;
    }

    const card = full.cards[seed - 1];
    assert.ok(card, `seed ${seed}: no proof to corrupt`);
    const single = { commitment, cards: [card], complete: false };
    const reject = (changed: DeckReveal, why: string): void => {
      const changedCard = changed.cards[0];
      assert.ok(changedCard);
      // The fixture is only a control if the rule itself says it must fail.
      assert.notEqual(rootFromProof(changed.commitment.context, changedCard), changed.commitment.root);
      assert.equal(
        verifyDeckReveal(changed).ok,
        false,
        `seed ${seed}, position ${card.index}: accepted ${why}`,
      );
    };

    for (let byte = 0; byte < 32; byte++) {
      const bit = (seed + byte) % 8;
      reject(
        { ...single, cards: [{ ...card, saltHex: flipByte(card.saltHex, byte, bit) }] },
        `salt byte ${byte}`,
      );
      reject(
        { ...single, commitment: { ...commitment, root: flipByte(commitment.root, byte, bit) } },
        `root byte ${byte}`,
      );
      byteFlips += 2;
      for (let level = 0; level < card.proof.length; level++) {
        const proof = card.proof.map((hash, at) => (at === level ? flipByte(hash, byte, bit) : hash));
        reject({ ...single, cards: [{ ...card, proof }] }, `sibling ${level}, byte ${byte}`);
        byteFlips++;
      }
    }
    for (const otherCard of DECK_IDS) {
      if (otherCard === card.card) continue;
      reject({ ...single, cards: [{ ...card, card: otherCard }] }, `substituted card ${otherCard}`);
      cardChanges++;
    }
    reject({ ...single, cards: [{ ...card, index: (card.index + 1) % 52 }] }, 'moved leaf');
    reject({ ...single, cards: [{ ...card, proof: card.proof.slice(1) }] }, 'truncated path');
    // A path of the wrong height climbs to its own root, so only the shape rule can refuse it.
    for (const proof of [card.proof.slice(0, 5), [...card.proof, card.proof[0] ?? '']]) {
      const forged = { ...card, proof };
      reject(
        { ...single, commitment: { ...commitment, root: climb(context, forged) }, cards: [forged] },
        'height',
      );
      formatChecks++;
    }
    reject({ ...single, commitment: { ...commitment, context: `other-${context}` } }, 'another hand context');
    formatChecks += 3;

    assert.equal(
      verifyDeckReveal({ ...single, cards: [card, card] }).ok,
      false,
      `seed ${seed}: accepted a duplicate position`,
    );
    // Two paths can both climb to one root while their leaves claim the same card; only the
    // permutation rule rejects the pair.
    const [left, right] = full.cards;
    assert.ok(left && right);
    const repeated = { ...right, card: left.card };
    const leafHex = (entry: RevealedCard) =>
      leaf(context, entry.index, Buffer.from(entry.saltHex, 'hex'), entry.card).toString('hex');
    const duplicatePair = [
      { ...left, proof: [leafHex(repeated), ...left.proof.slice(1)] },
      { ...repeated, proof: [leafHex(left), ...right.proof.slice(1)] },
    ];
    const [first, second] = duplicatePair;
    assert.ok(first && second);
    const root = rootFromProof(context, first);
    assert.ok(root);
    assert.equal(rootFromProof(context, second), root, `seed ${seed}: duplicate fixture paths disagree`);
    const duplicateCommitment = { ...commitment, root };
    for (const entry of duplicatePair) {
      assert.equal(verifyDeckReveal({ ...single, commitment: duplicateCommitment, cards: [entry] }).ok, true);
    }
    assert.equal(
      verifyDeckReveal({ ...single, commitment: duplicateCommitment, cards: duplicatePair }).ok,
      false,
      `seed ${seed}: accepted cryptographically valid paths with a duplicate card`,
    );
    formatChecks += 2;
  }
  reach(proofs, 2704, 'valid proofs across all deck positions');
  reach(byteFlips, 13312, 'single-byte flips across salts, roots and all sibling levels');
  reach(cardChanges, 2652, 'substituted legal card IDs');
  reach(formatChecks, 364, 'position, shape, context and uniqueness controls');
  t.diagnostic(
    `valid proofs ${proofs}, byte flips ${byteFlips}, card changes ${cardChanges}, other controls ${formatChecks}`,
  );
});

const BOARD_SIZE = { preflop: 0, flop: 3, turn: 4, river: 5, showdown: 5 } as const;

/**
 * What a view or event may carry. `card` and `salt` are the only leaves that may hold secret material and
 * are checked against the recipient's entitlement; `digest` is a Merkle hash. Every other leaf is checked
 * by the twin-deck test, which changes only the cards and salts the recipient may not see and demands the
 * same bytes.
 */
type Leaf = 'int' | 'seat' | 'card' | 'string' | 'boolean' | 'salt' | 'digest';
type Shape =
  | Leaf
  | { readonly oneOf: readonly (string | number)[] }
  | { readonly nullable: Shape }
  | { readonly array: Shape }
  | { readonly bySeat: Shape }
  | { readonly fields: Readonly<Record<string, Shape>>; readonly optional?: readonly string[] };
type AllKeys<T> = T extends unknown ? keyof T : never;
type Fields<T> = Record<AllKeys<T>, Shape>;

const nullable = (shape: Shape): Shape => ({ nullable: shape });
const arrayOf = (shape: Shape): Shape => ({ array: shape });
const oneOf = (...values: readonly (string | number)[]): Shape => ({ oneOf: values });

const ACTION = {
  fields: {
    type: oneOf('fold', 'check', 'call', 'bet', 'raise'),
    to: 'int',
  } satisfies Fields<Action>,
  optional: ['to'],
};
const LOGGED_ACTION = {
  fields: {
    sequence: 'int',
    street: oneOf(...BETTING_STREETS),
    seat: 'seat',
    playerId: 'string',
    action: ACTION,
    amountPaid: 'int',
    betLevelAfter: 'int',
    potAfter: 'int',
    wasAutomatic: 'boolean',
    actionId: nullable('string'),
  } satisfies Fields<LoggedAction>,
};
const FORCED_BET = {
  fields: {
    kind: oneOf('ante', 'smallBlind', 'bigBlind'),
    seat: 'seat',
    amount: 'int',
    wasShort: 'boolean',
  } satisfies Fields<ForcedBet>,
};
const POT = {
  fields: {
    amount: 'int',
    eligibleSeats: arrayOf('seat'),
    capPerSeat: 'int',
    index: 'int',
  } satisfies Fields<Pot>,
};
const PAIR = arrayOf('card');
const RESULT = {
  fields: {
    showdowns: arrayOf({
      fields: {
        seat: 'seat',
        playerId: 'string',
        holeCards: PAIR,
        score: 'int',
        description: 'string',
        bestFive: arrayOf('card'),
      } satisfies Fields<SeatShowdown>,
    }),
    pots: arrayOf(POT),
    awards: arrayOf({
      fields: {
        potIndex: 'int',
        amount: 'int',
        seat: 'seat',
        playerId: 'string',
        wasSplit: 'boolean',
        oddChips: 'int',
      } satisfies Fields<PotAward>,
    }),
    netBySeat: { bySeat: 'int' },
    endedByFold: 'boolean',
    reveal: {
      fields: {
        commitment: {
          fields: {
            algorithm: oneOf('sha256'),
            version: oneOf(COMMITMENT_VERSION),
            root: 'digest',
            context: 'string',
          } satisfies Fields<DeckCommitment>,
        },
        cards: arrayOf({
          fields: {
            index: 'int',
            card: 'card',
            saltHex: 'salt',
            proof: arrayOf('digest'),
          } satisfies Fields<RevealedCard>,
        }),
        complete: 'boolean',
      } satisfies Fields<DeckReveal>,
    },
  } satisfies Fields<HandResult>,
};
const SEAT_VIEW = {
  fields: {
    seat: 'seat',
    playerId: 'string',
    stack: 'int',
    committedThisStreet: 'int',
    committedTotal: 'int',
    status: oneOf('active', 'folded', 'allIn', 'sittingOut'),
    position: nullable(oneOf('BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'MP', 'HJ', 'CO', 'BTN/SB')),
    holeCards: nullable(PAIR),
    isSelf: 'boolean',
    isButton: 'boolean',
    isToAct: 'boolean',
  } satisfies Fields<SeatView>,
};
const PLAYER_VIEW: Shape = {
  fields: {
    handId: 'string',
    roomId: 'string',
    handNumber: 'int',
    config: {
      fields: {
        smallBlind: 'int',
        bigBlind: 'int',
        ante: 'int',
        maxSeats: 'int',
        actionTimeoutSeconds: 'int',
      } satisfies Fields<TableConfig>,
    },
    street: oneOf('preflop', 'flop', 'turn', 'river', 'showdown', 'complete'),
    board: arrayOf('card'),
    buttonSeat: 'seat',
    seats: arrayOf(SEAT_VIEW),
    toAct: nullable('seat'),
    betLevel: 'int',
    minimumRaiseTo: 'int',
    potTotal: 'int',
    pots: arrayOf(POT),
    forcedBets: arrayOf(FORCED_BET),
    actions: arrayOf(LOGGED_ACTION),
    actionSequence: 'int',
    legalActions: arrayOf({
      fields: {
        type: oneOf('fold', 'check', 'call', 'bet', 'raise'),
        minTo: 'int',
        maxTo: 'int',
        costAtMin: 'int',
        allInAtMax: 'boolean',
        note: 'string',
      } satisfies Fields<LegalAction>,
      optional: ['minTo', 'maxTo', 'costAtMin', 'allInAtMax', 'note'],
    }),
    amountToCall: 'int',
    commitmentRoot: 'digest',
    commitmentContext: 'string',
    result: nullable(RESULT),
    viewerSeat: nullable('seat'),
    randomSourceKind: oneOf('csprng', 'deterministic-test-only', 'fixed-deck-scenario'),
  } satisfies Fields<PlayerView>,
};
const EVENT_FIELDS = {
  handStarted: { handId: 'string', commitment: 'digest' },
  forcedBetsPosted: { forcedBets: arrayOf(FORCED_BET) },
  holeCardsDealt: { seats: arrayOf('seat') },
  actionApplied: { action: LOGGED_ACTION },
  streetAdvanced: { street: oneOf('flop', 'turn', 'river'), newCards: arrayOf('card') },
  potsFormed: { pots: arrayOf(POT) },
  handComplete: { result: RESULT },
} satisfies { [K in HandEvent['type']]: Fields<Omit<Extract<HandEvent, { type: K }>, 'type'>> };

function eventShape(type: HandEvent['type']): Shape {
  return { fields: { type: oneOf(type), ...EVENT_FIELDS[type] } };
}

interface Entitlement {
  /** Every card this recipient may see right now: the board, shown pairs, and its own pair. */
  readonly cards: ReadonlySet<number>;
  /** Salts of positions that are not public. */
  readonly sealedSalts: ReadonlySet<string>;
}

/**
 * Fails on any key, value type or seat outside `shape`; nothing is allowed by default. With `entitled`,
 * also fails on a card or salt this recipient may not see. Returns the value with every digest, and every
 * card not in `keep`, replaced by a marker, for comparing twins.
 */
function conform(
  value: unknown,
  shape: Shape,
  label: string,
  maxSeats: number,
  entitled?: Entitlement,
  keep?: ReadonlySet<number>,
): unknown {
  const hex = /^[0-9a-f]{64}$/;
  const isInt = (node: unknown, low: number, high: number) =>
    typeof node === 'number' && Number.isSafeInteger(node) && node >= low && node < high;
  const leafOk = (node: unknown, leaf: Leaf): boolean => {
    switch (leaf) {
      case 'int':
        return isInt(node, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
      case 'seat':
        return isInt(node, 0, maxSeats);
      case 'card':
        return isInt(node, 0, 52);
      case 'string':
        return typeof node === 'string';
      case 'boolean':
        return typeof node === 'boolean';
      case 'salt':
      case 'digest':
        return typeof node === 'string' && hex.test(node);
    }
  };
  // The path is kept as a stack and spelled out only on failure: this walk runs over every view of
  // every frame of every twin.
  const trail: (string | number)[] = [];
  const fail = (why: () => string): never => {
    const path = trail.map((step) => (typeof step === 'number' ? `[${step}]` : `.${step}`)).join('');
    assert.fail(`${label}: ${path === '' ? 'the value' : path.replace(/^\./, '')} ${why()}`);
  };
  const check = (ok: boolean, why: () => string): void => {
    if (!ok) fail(why);
  };
  const enter = <T>(step: string | number, run: () => T): T => {
    trail.push(step);
    const result = run();
    trail.pop();
    return result;
  };
  function walk(node: unknown, at: Shape): unknown {
    if (typeof at === 'string') {
      check(leafOk(node, at), () => `is not a ${at}: ${JSON.stringify(node)}`);
      if (at === 'card') {
        check(entitled?.cards.has(node as number) ?? true, () => `holds card ${node}, not visible here`);
        return keep?.has(node as number) ? node : '<card>';
      }
      if (at === 'string' || at === 'salt') {
        check(!entitled?.sealedSalts.has(node as string), () => 'holds a sealed salt');
      }
      return at === 'digest' ? '<digest>' : node;
    }
    if ('oneOf' in at) {
      check(at.oneOf.includes(node as string), () => `is not one of ${at.oneOf}: ${JSON.stringify(node)}`);
      return node;
    }
    if ('nullable' in at) return node === null ? null : walk(node, at.nullable);
    if ('array' in at) {
      if (!Array.isArray(node)) return fail(() => 'is not an array');
      return node.map((entry, index) => enter(index, () => walk(entry, at.array)));
    }
    if (node === null || typeof node !== 'object' || Object.getPrototypeOf(node) !== Object.prototype) {
      return fail(() => 'is not a plain object');
    }
    const entries = Object.entries(node);
    if ('bySeat' in at) {
      for (const [key] of entries) {
        check(/^\d+$/.test(key) && Number(key) < maxSeats, () => `is keyed by ${key}, not a seat`);
      }
      return Object.fromEntries(
        entries.map(([key, entry]) => [key, enter(key, () => walk(entry, at.bySeat))]),
      );
    }
    const optional = at.optional ?? [];
    for (const key of Object.keys(at.fields)) {
      check(key in node || optional.includes(key), () => `is missing ${key}`);
    }
    return Object.fromEntries(
      entries.map(([key, entry]) => {
        const fieldShape = at.fields[key];
        if (fieldShape === undefined) return fail(() => `carries ${key}, which no rule allows`);
        return [key, enter(key, () => walk(entry, fieldShape))];
      }),
    );
  }
  return walk(value, shape);
}

/** Dealing starts left of the button and goes round twice, one card at a time; the board follows. */
function dealOrder({ buttonSeat, config, seats }: StartHandOptions) {
  const clockwise = ({ seat }: (typeof seats)[number]) =>
    (seat - buttonSeat + config.maxSeats - 1) % config.maxSeats;
  const dealt = seats.filter(({ sittingOut }) => !sittingOut).toSorted((a, b) => clockwise(a) - clockwise(b));
  const positions = new Map(dealt.map(({ seat }, index) => [seat, [index, index + dealt.length]]));
  return { dealt, positions, boardStart: dealt.length * 2 };
}

interface PlayedViewer {
  readonly options: RedactOptions;
  /** The seat the rule says this recipient owns, or null for a spectator. */
  readonly owner: SeatIndex | null;
  readonly name: string;
}

/** Every seated player by id, three spectators by id, and every chair (occupied or not) by index. */
function viewersOf({ seats, config }: StartHandOptions): PlayedViewer[] {
  return [
    ...seats.map(({ playerId, seat }) => ({
      options: { viewerPlayerId: playerId },
      owner: seat,
      name: playerId,
    })),
    ...[null, 'visitor', ''].map((viewerPlayerId) => ({
      options: { viewerPlayerId },
      owner: null,
      name: `player ${JSON.stringify(viewerPlayerId)}`,
    })),
    ...[null, ...Array.from({ length: config.maxSeats }, (_, seat) => seat)].map((viewerSeat) => ({
      options: { viewerSeat },
      owner: seats.some(({ seat }) => seat === viewerSeat) ? viewerSeat : null,
      name: `chair ${viewerSeat}`,
    })),
  ];
}

test(`hole cards reach only their owner or a showdown, and only public cards are proved — property-tested (${HAND_CASES} cases, ${HAND_SEED_LABEL})`, (t) => {
  const completed = { 'checked-down': 0, 'folded-out': 0, 'one-folded': 0, 'all-in-runout': 0 };
  const eventCounts: Record<HandEvent['type'], number> = {
    handStarted: 0,
    forcedBetsPosted: 0,
    holeCardsDealt: 0,
    actionApplied: 0,
    streetAdvanced: 0,
    potsFormed: 0,
    handComplete: 0,
  };
  const foldOutsByStreet = { preflop: 0, flop: 0, turn: 0, river: 0 };
  let headsUpFoldOuts = 0;
  let liveFrames = 0;
  let spectatorViews = 0;
  let seatIndexViews = 0;
  let emptyChairViews = 0;
  let foldOutSpectatorViews = 0;
  let foldOutWinnerDenied = 0;
  let showdownFolderWithheld = 0;
  let ownerPairs = 0;
  let publicPairs = 0;
  let sealedPairs = 0;

  for (const ending of ENDINGS) {
    for (const seed of HAND_SEEDS) {
      const options = handOptions(seed, ending);
      const frames = playHand(seed, ending);
      const initial = frames[0]?.state;
      assert.ok(initial);
      const { config, seats } = options;
      const { dealt, positions, boardStart } = dealOrder(options);
      const deckCard = (index: number) => {
        const card = initial.deck[index];
        assert.ok(card !== undefined);
        return card;
      };
      const pairOf = (seat: SeatIndex) => positions.get(seat)?.map(deckCard);
      const context = `${options.roomId}:${options.handNumber}:${options.handId}`;
      const hand = `seed ${seed}, ${ending}`;
      if (ending === 'folded-out' && dealt.length === 2) headsUpFoldOuts++;

      assert.ok(isPermutationOfDeck(initial.deck), `${hand}: dealt deck is not a permutation`);
      const started = frames[0]?.events[0];
      assert.ok(started?.type === 'handStarted', `${hand}: first event`);
      const root = started.commitment;
      // The root published at the deal commits to this exact deck and these salts at every position.
      for (const entry of revealEverything(initial.commitment, {
        deck: initial.deck,
        salts: initial.deckSalts,
      }).cards) {
        assert.equal(entry.card, deckCard(entry.index), `${hand}: committed card at ${entry.index}`);
        assert.equal(rootFromProof(context, entry), root, `${hand}: committed proof at ${entry.index}`);
      }

      const viewers = viewersOf(options);

      let boardDealt = 0;
      let finalBoardSize = -1;
      for (const { state, played, events } of frames) {
        const label = `${hand}, ${state.street}, action ${played.length}`;
        const complete = state.street === 'complete';
        const folded = new Set(played.filter(({ action }) => action.type === 'fold').map(({ seat }) => seat));
        const foldOut = ending === 'folded-out';
        const lastAction = played.at(-1);
        const boardSize = complete
          ? foldOut
            ? BOARD_SIZE[lastAction?.street ?? 'preflop']
            : 5
          : BOARD_SIZE[state.street];
        const boardPositions = Array.from({ length: boardSize }, (_, index) => boardStart + index);
        const board = boardPositions.map(deckCard);
        const shown = complete && !foldOut ? dealt.filter(({ seat }) => !folded.has(seat)) : [];
        const shownSeats = new Set(shown.map(({ seat }) => seat));
        const publicPositions = [
          ...boardPositions,
          ...shown.flatMap(({ seat }) => positions.get(seat) ?? []),
        ];
        const publicSet = new Set(publicPositions);
        const sealedSalts = new Set(
          DECK_IDS.filter((index) => !complete || !publicSet.has(index)).map((index) =>
            saltHexAt(initial.deckSalts, index),
          ),
        );
        const publicCards = new Set([...board, ...[...shownSeats].flatMap((seat) => pairOf(seat) ?? [])]);

        if (complete) {
          finalBoardSize = boardSize;
          completed[ending]++;
          assert.equal(folded.size, foldOut ? dealt.length - 1 : Number(ending === 'one-folded'), label);
          if (foldOut && lastAction !== undefined) {
            foldOutsByStreet[lastAction.street]++;
          }
          if (ending === 'all-in-runout') {
            assert.equal(lastAction?.street, pivotFor(seed), `${label}: the shove was not the last action`);
            assert.equal(
              state.seats.filter(({ isAllInThisHand }) => isAllInThisHand).length,
              dealt.length,
              label,
            );
          }
        } else {
          liveFrames++;
        }

        const checkResult = (result: HandResult, who: string): void => {
          assert.equal(result.endedByFold, foldOut, who);
          assert.deepEqual(
            result.showdowns.map(({ seat }) => seat).toSorted((a, b) => a - b),
            [...shownSeats].toSorted((a, b) => a - b),
            `${who}: showdown seats`,
          );
          for (const showdown of result.showdowns) {
            const pair = pairOf(showdown.seat);
            assert.deepEqual(showdown.holeCards, pair, `${who}: showdown cards for seat ${showdown.seat}`);
            const available = new Set([...board, ...(pair ?? [])]);
            assert.ok(
              showdown.bestFive.every((card) => available.has(card)),
              `${who}: best five leaked a card`,
            );
          }
          assert.deepEqual(
            result.reveal.cards.map(({ index, card, saltHex }) => [index, card, saltHex]),
            publicPositions
              .toSorted((a, b) => a - b)
              .map((index) => [index, deckCard(index), saltHexAt(initial.deckSalts, index)]),
            `${who}: reveal must cover exactly the public cards`,
          );
          assert.equal(result.reveal.complete, false, `${who}: a hand result revealed the full deck`);
          assert.equal(result.reveal.commitment.root, root, `${who}: reveal changed the published root`);
          assert.equal(result.reveal.commitment.context, context, `${who}: reveal changed the context`);
          for (const entry of result.reveal.cards) {
            assert.equal(rootFromProof(context, entry), root, `${who}: public proof at ${entry.index}`);
          }
        };

        // Events feed the journal and the logs, so they get no owner: only what is public to everyone.
        for (const event of events) {
          const where = `${label}, ${event.type} event`;
          eventCounts[event.type]++;
          if (event.type === 'handStarted') {
            assert.deepEqual(event, { type: 'handStarted', handId: options.handId, commitment: root }, where);
          } else if (event.type === 'holeCardsDealt') {
            assert.deepEqual(
              Object.keys(event).toSorted(),
              ['seats', 'type'],
              `${where}: carries more than who was dealt`,
            );
            assert.deepEqual(
              event.seats.toSorted((a, b) => a - b),
              dealt.map(({ seat }) => seat).toSorted((a, b) => a - b),
              where,
            );
          } else if (event.type === 'streetAdvanced') {
            const size = BOARD_SIZE[event.street as keyof typeof BOARD_SIZE];
            assert.deepEqual(
              event.newCards,
              Array.from({ length: size - boardDealt }, (_, index) =>
                deckCard(boardStart + boardDealt + index),
              ),
              `${where}: new cards are not the next board positions`,
            );
            boardDealt = size;
          } else if (event.type === 'handComplete') {
            checkResult(event.result, where);
          }
          conform(event, eventShape(event.type), where, config.maxSeats, { cards: publicCards, sealedSalts });
        }

        for (const viewer of viewers) {
          const who = `${label}, viewer ${viewer.name}`;
          const { owner } = viewer;
          if (owner === null) spectatorViews++;
          if ('viewerSeat' in viewer.options) {
            seatIndexViews++;
            if (owner === null && viewer.options.viewerSeat !== null) emptyChairViews++;
          }
          if (complete && foldOut && owner === null) foldOutSpectatorViews++;
          const view = redactFor(state, viewer.options);
          assert.equal(view.viewerSeat, owner, who);
          assert.deepEqual(view.board, board, `${who}: public board`);
          assert.equal(view.commitmentRoot, root, `${who}: published root changed`);
          assert.equal(view.commitmentContext, context, `${who}: published context changed`);
          assert.deepEqual(
            view.seats.map(({ seat }) => seat).toSorted((a, b) => a - b),
            seats.map(({ seat }) => seat).toSorted((a, b) => a - b),
            `${who}: roster`,
          );
          const visible = new Set(shownSeats);
          if (owner !== null) visible.add(owner);
          for (const { seat, holeCards, isSelf } of view.seats) {
            const pair = pairOf(seat);
            assert.equal(isSelf, owner === seat, `${who}: self flag on seat ${seat}`);
            assert.deepEqual(
              holeCards,
              visible.has(seat) ? (pair ?? null) : null,
              `${who}: hole cards on seat ${seat}`,
            );
            if (pair === undefined) continue;
            if (owner === seat) ownerPairs++;
            else if (shownSeats.has(seat)) publicPairs++;
            else {
              sealedPairs++;
              if (complete && foldOut && !folded.has(seat)) foldOutWinnerDenied++;
              if (complete && ending === 'one-folded' && folded.has(seat)) showdownFolderWithheld++;
            }
          }

          if (complete) {
            assert.ok(view.result, `${who}: missing completed result`);
            checkResult(view.result, who);
          } else {
            assert.equal(view.result, null, `${who}: result before settlement`);
          }
          const cards = new Set([...publicCards, ...(owner === null ? [] : (pairOf(owner) ?? []))]);
          conform(view, PLAYER_VIEW, who, config.maxSeats, { cards, sealedSalts });
        }
      }
      assert.equal(boardDealt, finalBoardSize, `${hand}: street events dealt a different board`);
    }
  }
  for (const ending of ENDINGS) reach(completed[ending], HAND_SEEDS.length, `completed ${ending}`);
  const eventFloors: Record<HandEvent['type'], number> = {
    handStarted: HAND_CASES,
    forcedBetsPosted: HAND_CASES,
    holeCardsDealt: HAND_CASES,
    actionApplied: 802,
    streetAdvanced: 168,
    potsFormed: HAND_CASES,
    handComplete: HAND_CASES,
  };
  for (const [type, count] of Object.entries(eventCounts)) {
    reach(count, eventFloors[type as HandEvent['type']], `${type} events`);
  }
  for (const [street, count] of Object.entries(foldOutsByStreet))
    reach(count, 4, `fold-outs on the ${street}`);
  reach(headsUpFoldOuts, 2, 'heads-up fold-outs');
  reach(liveFrames, 780, 'live frames');
  reach(spectatorViews, 4000, 'spectator and unrecognised viewer frames');
  reach(seatIndexViews, 6000, 'views requested by seat index');
  reach(emptyChairViews, 650, 'views requested for an empty chair');
  reach(foldOutSpectatorViews, 80, 'spectator views of a completed fold-out');
  reach(foldOutWinnerDenied, 200, "completed fold-out views denied the winner's pair");
  reach(showdownFolderWithheld, 200, "completed showdown views denied the folder's pair");
  reach(ownerPairs, 7500, 'owner entitlements');
  reach(publicPairs, 2400, 'showdown entitlements for non-owners');
  reach(sealedPairs, 50000, 'private pairs withheld from non-owners');
  t.diagnostic(
    `completed ${JSON.stringify(completed)}, events ${JSON.stringify(eventCounts)}, ` +
      `fold-outs ${JSON.stringify(foldOutsByStreet)}, heads-up ${headsUpFoldOuts}, ` +
      `live frames ${liveFrames}, spectator ${spectatorViews}, by chair ${seatIndexViews}, ` +
      `empty chair ${emptyChairViews}, fold-out spectator ${foldOutSpectatorViews}, ` +
      `fold-out winner denied ${foldOutWinnerDenied}, showdown folder withheld ${showdownFolderWithheld}, ` +
      `pairs own/public/sealed ${ownerPairs}/${publicPairs}/${sealedPairs}`,
  );
});

/** `base` with the cards at `positions` rotated `shift` places among themselves; nothing else moves. */
function rotateAt(base: readonly number[], positions: readonly number[], shift: number): number[] {
  const deck = [...base];
  positions.forEach((position, at) => {
    const from = positions[(at + shift) % positions.length];
    assert.ok(from !== undefined);
    deck[position] = base[from] ?? -1;
  });
  return deck;
}

/**
 * Non-interference: a twin hand whose cards and salts differ only where the recipient may not look must
 * reach it as the same bytes, cards and Merkle hashes aside (those are pinned per recipient above). This is
 * what catches a hidden card or salt under an allowed key: a count, a string, a seat list, a raise size.
 */
test(`changing cards and salts nobody may see changes nothing anybody receives — property-tested (${HAND_CASES} cases × 2 twins × 2 families, ${HAND_SEED_LABEL})`, (t) => {
  const compared = { live: 0, settled: 0 };
  const viewsCompared = { live: 0, settled: 0 };
  let sealedMoved = 0;
  for (const ending of ENDINGS) {
    for (const seed of HAND_SEEDS) {
      const hand = `seed ${seed}, ${ending}`;
      const options = handOptions(seed, ending);
      const shuffled = playHand(seed, ending)[0]?.state.deck;
      assert.ok(shuffled);
      // Base and twins deal a fixed deck from one seed, so only the salts a twin inverts can differ.
      const base = playHand(seed, ending, { deck: shuffled, resalted: [] });
      const played = base.at(-1)?.played ?? [];
      assert.equal(base.at(-1)?.state.street, 'complete', `${hand}: base hand did not settle`);
      // Public at the end: the board dealt, and every unfolded pair unless the hand was folded out.
      const { dealt, positions, boardStart } = dealOrder(options);
      const foldOut = ending === 'folded-out';
      const folded = new Set(played.filter(({ action }) => action.type === 'fold').map(({ seat }) => seat));
      const boardSize = foldOut ? BOARD_SIZE[played.at(-1)?.street ?? 'preflop'] : 5;
      const publicPositions = new Set([
        ...Array.from({ length: boardSize }, (_, index) => boardStart + index),
        ...(foldOut
          ? []
          : dealt.filter(({ seat }) => !folded.has(seat)).flatMap(({ seat }) => positions.get(seat) ?? [])),
      ]);
      const sealed = DECK_IDS.filter((index) => !publicPositions.has(index));
      const viewers = viewersOf(options);
      // Compared as JSON: the masked walk keeps each object's own key order, so equal means equal bytes.
      // Public cards are the same in a settled twin, so they are compared exactly: their order and which
      // tied five are chosen could otherwise carry a sealed card.
      const keepByFamily = {
        live: new Set<number>(),
        settled: new Set([...publicPositions].map((index) => shuffled[index] as number)),
      };
      const received = (
        frame: PrivacyFrame,
        where: string,
        keep: ReadonlySet<number>,
      ): { events: string; views: string[] } => ({
        events: JSON.stringify(
          frame.events.map((event) =>
            conform(event, eventShape(event.type), where, options.config.maxSeats, undefined, keep),
          ),
        ),
        views: viewers.map((viewer) =>
          JSON.stringify(
            conform(
              redactFor(frame.state, viewer.options),
              PLAYER_VIEW,
              where,
              options.config.maxSeats,
              undefined,
              keep,
            ),
          ),
        ),
      });
      const families = {
        // Every card moves, so only frames before any card is shown can agree.
        live: [1, 27].map((shift) => rotateAt(shuffled, DECK_IDS, shift)),
        // The public cards stay; every other position takes another sealed card.
        settled: [1, Math.floor(sealed.length / 2)].map((shift) => rotateAt(shuffled, sealed, shift)),
      };
      for (const [family, decks] of Object.entries(families) as [keyof typeof families, number[][]][]) {
        const keep = keepByFamily[family];
        const baseReceived = base.map((frame, index) =>
          received(frame, `${hand}, base frame ${index}`, keep),
        );
        for (const [twinIndex, deck] of decks.entries()) {
          const label = `${hand}, ${family} twin ${twinIndex}`;
          const moved = family === 'live' ? DECK_IDS : sealed;
          for (const index of moved) {
            assert.notEqual(deck[index], shuffled[index], `${label}: position ${index} did not change`);
            sealedMoved++;
          }
          const twin = playHand(seed, ending, { deck, resalted: moved });
          assert.equal(twin.length, base.length, `${label}: the twin played a different number of actions`);
          const [twinSalts, baseSalts] = [twin[0]?.state.deckSalts, base[0]?.state.deckSalts];
          assert.ok(twinSalts && baseSalts);
          for (const index of DECK_IDS) {
            assert.equal(
              saltHexAt(twinSalts, index) === saltHexAt(baseSalts, index),
              !moved.includes(index),
              `${label}: salt at ${index} must change exactly when its card does`,
            );
          }
          for (const [frameIndex, frame] of base.entries()) {
            const other = twin[frameIndex];
            assert.ok(other);
            if (family === 'live' && frame.state.street === 'complete') continue;
            const where = `${label}, ${frame.state.street}, action ${frame.played.length}`;
            assert.deepEqual(other.played, frame.played, `${where}: actions`);
            const expected = baseReceived[frameIndex];
            const actual = received(other, where, keep);
            assert.ok(expected);
            assert.deepEqual(
              actual.events,
              expected.events,
              `${where}: events depend on cards nobody may see`,
            );
            for (const [viewerIndex, viewer] of viewers.entries()) {
              assert.deepEqual(
                actual.views[viewerIndex],
                expected.views[viewerIndex],
                `${where}, viewer ${viewer.name}: view depends on cards it may not see`,
              );
              viewsCompared[family]++;
            }
            compared[family]++;
          }
        }
      }
    }
  }
  reach(compared.live, 2 * 802, 'live frames compared with an every-card twin');
  reach(compared.settled, 2 * (802 + HAND_CASES), 'frames compared with a sealed-card twin');
  reach(viewsCompared.live, 24432, 'live views compared');
  reach(viewsCompared.settled, 26336, 'views compared with a sealed-card twin');
  reach(sealedMoved, 12008, 'twin positions changed');
  t.diagnostic(
    `frames live/settled ${compared.live}/${compared.settled}, views ${viewsCompared.live}/${viewsCompared.settled}, ` +
      `positions changed ${sealedMoved}`,
  );
});

test('one player id in two seats sees no hole cards — examples (every frame of seed 1 for each ending)', (t) => {
  let views = 0;
  for (const ending of ENDINGS) {
    for (const { state, played } of playHand(1, ending)) {
      const [first, second] = state.seats.filter(({ holeCards }) => holeCards !== null);
      assert.ok(first && second);
      const shared = {
        ...state,
        seats: state.seats.map((seat) =>
          seat.seat === second.seat ? { ...seat, playerId: first.playerId } : seat,
        ),
      };
      const shown = new Set(
        (state.street === 'complete' ? state.result?.showdowns : [])?.map(({ seat }) => seat),
      );
      const view = redactFor(shared, { viewerPlayerId: first.playerId });
      const label = `seed 1, ${ending}, action ${played.length}`;
      assert.equal(view.viewerSeat, null, `${label}: an ambiguous id resolved to a seat`);
      for (const seat of view.seats) {
        assert.equal(seat.isSelf, false, `${label}: seat ${seat.seat} claimed by an ambiguous id`);
        if (!shown.has(seat.seat))
          assert.equal(seat.holeCards, null, `${label}: seat ${seat.seat} cards shown`);
      }
      views++;
    }
  }
  reach(views, 40, 'frames viewed by an ambiguous id');
  t.diagnostic(`frames ${views}`);
});

test(`the engine action journal and action events carry only betting data — property-tested (${HAND_CASES} cases, ${HAND_SEED_LABEL})`, (t) => {
  const expectedKeys = [
    'sequence',
    'street',
    'seat',
    'playerId',
    'action',
    'amountPaid',
    'betLevelAfter',
    'potAfter',
    'wasAutomatic',
    'actionId',
  ].sort();
  let entries = 0;
  let folds = 0;
  for (const ending of ENDINGS) {
    for (const seed of HAND_SEEDS) {
      const frames = playHand(seed, ending);
      for (const { state, played, events } of frames) {
        const label = `seed ${seed}, ${ending}, action ${played.length}`;
        const journal = redactFor(state, { viewerPlayerId: null }).actions;
        assert.equal(journal.length, played.length, label);
        for (const [index, expected] of played.entries()) {
          const entry = journal[index];
          assert.ok(entry, label);
          assert.deepEqual(
            Object.keys(entry).sort(),
            expectedKeys,
            `${label}: unexpected action journal fields`,
          );
          assert.deepEqual(entry.action, expected.action, `${label}: unexpected action payload`);
          assert.equal(entry.sequence, index + 1, label);
          assert.equal(entry.street, expected.street, label);
          assert.equal(entry.seat, expected.seat, label);
          assert.equal(
            entry.playerId,
            state.seats.find(({ seat }) => seat === expected.seat)?.playerId,
            label,
          );
          assert.equal(typeof entry.amountPaid, 'number', label);
          assert.equal(typeof entry.betLevelAfter, 'number', label);
          assert.equal(typeof entry.potAfter, 'number', label);
          assert.equal(entry.wasAutomatic, false, label);
          assert.equal(entry.actionId, null, label);
        }
        if (played.length === 0) continue;
        assert.deepEqual(
          events.filter(({ type }) => type === 'actionApplied'),
          [{ type: 'actionApplied', action: journal.at(-1) }],
          `${label}: action event differs from the public journal entry`,
        );
        entries++;
        if (played.at(-1)?.action.type === 'fold') folds++;
      }
    }
  }
  reach(entries, 802, 'action journal entries and events');
  reach(folds, 63, 'fold entries and events');
  t.diagnostic(`action entries and events ${entries}, folds ${folds}`);
});

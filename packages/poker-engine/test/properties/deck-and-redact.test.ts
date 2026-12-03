/**
 * Deck, commitment and hidden information, checked against a second implementation. Merkle proofs are
 * rebuilt here with node:crypto from ADR 0004, and who may see a card is derived from the deal order and
 * how the hand ended, never from `redactFor` or `cardsHiddenFrom`. Nothing here calls `verifyDeckReveal`
 * as an oracle; it is only ever the thing under test.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  commitToDeckOrder,
  type DeckReveal,
  type RevealedCard,
  revealEverything,
  verifyDeckReveal,
} from '../../src/commitment.ts';
import { HandStateError, startHand } from '../../src/machine.ts';
import { type RedactOptions, redactFor } from '../../src/redact.ts';
import {
  createDeterministicRandomForTests,
  createSamplingRandom,
  RandomnessError,
  type RandomSource,
  shuffledDeck,
  shuffleInPlace,
} from '../../src/rng.ts';
import type { HandEvent, HandResult, SeatIndex } from '../../src/types.ts';
import { ENDINGS, HAND_SEEDS, handOptions, pivotFor, playHand } from './deck-generate.ts';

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
    const bounds: number[] = [];
    const random = createDeterministicRandomForTests(seed);
    const deck = shuffledDeck({
      ...random,
      nextInt(bound) {
        bounds.push(bound);
        return random.nextInt(bound);
      },
    });
    assert.ok(isPermutationOfDeck(deck), `seed ${seed}: deck is not a permutation`);
    assert.deepEqual(
      bounds,
      expectedBounds,
      `seed ${seed}: 52 cards were not shuffled by the proved shuffle`,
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
 * ADR 0004: leaf(i) = SHA-256(0x00 ‖ domain ‖ len(ctx) ‖ ctx ‖ i ‖ salt_i ‖ card_i). The ADR gives no
 * field widths; UTF-8 context, big-endian uint32 length and position, and a one-byte card are the wire
 * format a browser verifier must match. Padding leaves are never needed: a proof carries them as siblings.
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
 * Every place a card, deck, salt or position may legitimately appear, with array indices erased. Any
 * other key that spells one of them, in any case or separator, is a leak.
 */
const CARD_PATHS = new Set([
  'board',
  'newCards',
  'seats[].holeCards',
  'result.showdowns[].holeCards',
  'result.reveal',
  'result.reveal.cards',
  'result.reveal.cards[].card',
  'result.reveal.cards[].saltHex',
]);
const CARD_WORD = /card|deck|salt|hole|board|reveal|cursor/;

interface Entitlement {
  /** Pairs this recipient may see, as JSON. */
  readonly pairs: ReadonlySet<string>;
  /** Salts of positions that never became public to anyone. */
  readonly sealedSalts: ReadonlySet<string>;
}

function assertNoSealedMaterial(value: unknown, entitled: Entitlement, label: string): void {
  function scan(node: unknown, path: string): void {
    assert.ok(!ArrayBuffer.isView(node), `${label}: raw bytes at ${path}`);
    if (typeof node === 'string') {
      assert.ok(!entitled.sealedSalts.has(node), `${label}: sealed salt at ${path}`);
    } else if (Array.isArray(node)) {
      assert.ok(!(node.length === 52 && isPermutationOfDeck(node)), `${label}: full deck at ${path}`);
      node.forEach((entry, index) => {
        scan(entry, `${path}[${index}]`);
      });
    } else if (node !== null && typeof node === 'object') {
      for (const [key, entry] of Object.entries(node)) {
        const field = path === '' ? key : `${path}.${key}`;
        const normalized = key.toLowerCase().replace(/[^a-z]/g, '');
        if (CARD_WORD.test(normalized)) {
          assert.ok(CARD_PATHS.has(field.replace(/\[\d+\]/g, '[]')), `${label}: card field at ${field}`);
          if (normalized === 'holecards' && entry !== null) {
            assert.ok(entitled.pairs.has(JSON.stringify(entry)), `${label}: unentitled pair at ${field}`);
          }
        }
        scan(entry, field);
      }
    }
  }
  scan(value, '');
}

interface PlayedViewer {
  readonly options: RedactOptions;
  /** The seat the rule says this recipient owns, or null for a spectator. */
  readonly owner: SeatIndex | null;
  readonly name: string;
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
      const { buttonSeat, config, seats } = options;
      // Dealing starts left of the button and goes round twice, one card at a time.
      const clockwise = ({ seat }: (typeof seats)[number]) =>
        (seat - buttonSeat + config.maxSeats - 1) % config.maxSeats;
      const dealt = seats
        .filter(({ sittingOut }) => !sittingOut)
        .toSorted((a, b) => clockwise(a) - clockwise(b));
      const positions = new Map(dealt.map(({ seat }, index) => [seat, [index, index + dealt.length]]));
      const boardStart = dealt.length * 2;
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

      const viewers: PlayedViewer[] = [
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
        const shownPairs = new Set([...shownSeats].map((seat) => JSON.stringify(pairOf(seat))));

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
          assertNoSealedMaterial(event, { pairs: shownPairs, sealedSalts }, where);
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
          const pairs = new Set(shownPairs);
          if (owner !== null && pairOf(owner) !== undefined) pairs.add(JSON.stringify(pairOf(owner)));
          assertNoSealedMaterial(view, { pairs, sealedSalts }, who);
        }
      }
      assert.equal(boardDealt, finalBoardSize, `${hand}: street events dealt a different board`);
    }
  }
  for (const ending of ENDINGS) reach(completed[ending], HAND_SEEDS.length, `completed ${ending}`);
  for (const [type, count] of Object.entries(eventCounts)) reach(count, HAND_CASES, `${type} events`);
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
  reach(entries, 780, 'action journal entries and events');
  reach(folds, 50, 'fold entries and events');
  t.diagnostic(`action entries and events ${entries}, folds ${folds}`);
});

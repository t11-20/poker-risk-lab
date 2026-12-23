# Deck commitment: the exact format

[ADR 0004](../adr/0004-merkle-deck-commitment.md) decides that each hand commits to its deck as a
per-card Merkle tree. It does not give byte widths, the padding leaf, the context string or which
deck positions a hand deals. This page gives all of them, as the code does them, so that someone
outside the project could write their own verifier for a published reveal. The code is in
`packages/poker-engine/src/commitment.ts`. A bare file name such as `machine.ts`, `cards.ts`,
`positions.ts` or `secure-random.ts` is in that same directory. Where this page and the code
disagree, the code is right.

`packages/poker-engine/test/commitment-format-doc.test.ts` reads this file, but not all of it. It
reads the constants table, the three byte tables, the pairing table under [Tree](#tree), the step
table under [Proof](#proof), the context template, the blocks of both position examples and of the
worked example, and every citation written as a name followed by a file and line. From the tables
alone, using SHA-256 and nothing from the engine, it builds the example tree and checks every one of
its 52 proofs, and it checks that the engine gives the same values. Of the refusal table it reads
only the number of rows, their order and the reason column, which must match the engine's. If you
change any of those, the test fails until this page matches. It does not read the other prose,
including the wording of each refusal, so a sentence can go out of date without the test noticing.

## Constants

| Name | Value | Code |
| --- | --- | --- |
| hash | `sha256` | `commitment.ts:35`, every hash is SHA-256 with a 32-byte digest |
| version | `prl-deck-v2` | `COMMITMENT_VERSION`, `commitment.ts:24` |
| salt bytes | `32` | `SALT_BYTES`, `commitment.ts:25` |
| deck size | `52` | `DECK_SIZE`, `cards.ts:53` |
| leaf count | `64` | `LEAF_COUNT`, `commitment.ts:27` |
| proof length | `6` | `PROOF_LENGTH`, `commitment.ts:28` |

Every hash and salt on the wire is lowercase hex with no prefix: 64 characters for 32 bytes
(`commitment.ts:245`, `:271`, `:285`).

## Cards

A card is one integer from 0 to 51: `rank × 4 + suit` (`makeCard`, `cards.ts:69`). Rank goes from
0 for `2` up to 12 for `A`, in the order `2 3 4 5 6 7 8 9 T J Q K A` (`cards.ts:18`). Suit goes
from 0 to 3, in the order `c d h s` (`cards.ts:19`). So `2c` is 0, `3s` is 7 and `As` is 51.

## Context

The context is the string `{roomId}:{handNumber}:{handId}` (`machine.ts:172`). The hand number is
written in decimal. The ids are put in exactly as the server holds them, and colons inside them
are not escaped. A verifier never needs to split the string again: it hashes the `context` string
the reveal carries, as UTF-8 bytes, after checking that string against the published context (see
[Proof](#proof)). An empty context is refused (`commitment.ts:187`).

## Leaves and nodes

All integers are unsigned and big-endian. The fields of each hash input are concatenated in the
order of the rows, with nothing between them.

### Card leaf

Positions 0 to 51 (`leafHash`, `commitment.ts:90`).

| # | Field | Bytes | Value |
| --- | --- | --- | --- |
| 1 | tag | 1 | `0x00` |
| 2 | domain | 11 | the UTF-8 bytes of `prl-deck-v2`, with no length prefix (`commitment.ts:88`) |
| 3 | context length | 4 | the number of bytes in the UTF-8 context (`commitment.ts:75`) |
| 4 | context | variable | the context, as UTF-8 |
| 5 | position | 4 | the position in the deck, 0 to 51 (`commitment.ts:82`) |
| 6 | salt | 32 | the salt for that position |
| 7 | card | 1 | the card id, 0 to 51 |

### Padding leaf

Positions 52 to 63 fill the tree out to 64 leaves (`paddingLeafHash`, `commitment.ts:106`). A
padding leaf has no salt and no card. Anyone holding the context can compute one, and they are
never revealed.

| # | Field | Bytes | Value |
| --- | --- | --- | --- |
| 1 | tag | 1 | `0x02` |
| 2 | domain | 11 | the UTF-8 bytes of `prl-deck-v2` |
| 3 | context length | 4 | the number of bytes in the UTF-8 context |
| 4 | context | variable | the context, as UTF-8 |
| 5 | position | 4 | the position in the deck, 52 to 63 |

### Internal node

(`nodeHash`, `commitment.ts:115`)

| # | Field | Bytes | Value |
| --- | --- | --- | --- |
| 1 | tag | 1 | `0x01` |
| 2 | left | 32 | the left child's hash |
| 3 | right | 32 | the right child's hash |

The three tags keep the three kinds of input apart. Without them an internal node could be passed
off as a leaf, which is the classic Merkle second-preimage attack.

## Tree

The 64 leaves are in position order. Each level pairs two nodes to make node `k` on the level above:

| Node | Left child | Right child |
| --- | --- | --- |
| `k` | `2k` | `2k + 1` |

So the levels have 64, 32, 16, 8, 4, 2 and then 1 node. The last one is the root (`buildLevels`,
`commitment.ts:146`). A level can never have an odd number of nodes, because the padding takes the
52 cards up to a power of two. The builder throws on an odd level rather than duplicating or
promoting a node (`commitment.ts:154`).

## Proof

A proof is the six sibling hashes from the leaf up to the root (`buildProof`, `commitment.ts:164`).
To check one, start from the leaf hash at index `i`. For each sibling in turn, take the next hash
from this table, then halve `i`, rounding down. A proof is valid when the final hash equals the root
(`commitment.ts:293`–`300`).

| `i` | Next hash |
| --- | --- |
| even | `node(current, sibling)` |
| odd | `node(sibling, current)` |

`verifyDeckReveal` (`commitment.ts:237`) checks the reveal's commitment first, in rows 1 to 3 below
(`commitment.ts:239`–`247`). It then takes the cards in order. Each card is checked and then hashed
before the next one is looked at. These are all the refusals, in the order the engine checks them,
with the reason it gives (`…` stands for a value):

| # | Refused when | Reason |
| --- | --- | --- |
| 1 | the version is not `prl-deck-v2` | `unsupported commitment version …` |
| 2 | the algorithm is not `sha256` | `unsupported algorithm …` |
| 3 | the root is not 64 lowercase hex characters | `root is not a 32-byte hex hash` |
| 4 | a position is not a whole number from 0 to 51 | `invalid deck position …` |
| 5 | a position was already revealed | `deck position … revealed twice` |
| 6 | a card is not a whole number from 0 to 51 | `invalid card id …` |
| 7 | a card was already revealed at another position | `card … revealed at two positions` |
| 8 | a salt is not 64 lowercase hex characters | `salt for position … is not 32 hex bytes` |
| 9 | a proof does not have exactly six siblings | `proof for position … has … hashes, expected …` |
| 10 | a sibling is not 64 lowercase hex characters | `proof for position … is malformed` |
| 11 | the proof does not lead to the root | `position … does not prove against the published root` |

The first refusal ends the check. Its `verifiedIndices` lists the positions that had already passed.
A reveal with no cards passes, with `verifiedIndices` empty.

The root and context the proofs are checked against come from the reveal itself, so a reveal of a
different hand passes against its own root. Before verifying, compare `reveal.commitment.root` with
the published `commitmentRoot`, and `reveal.commitment.context` with the published
`commitmentContext`. If either one differs, stop. The hand-review page does this in the browser
(`apps/web/src/lib/deck-proof.ts:184`–`185`).

## Which positions a hand deals and reveals

- **Who is dealt in.** A seat is dealt in when its player is not sitting out and has chips
  (`playing`, `machine.ts:115`). Any other seat, occupied or not, gets no cards and no positions.
- **Hole cards.** Cards are dealt one at a time and the table goes round twice. The first card goes
  to the first seat dealt in clockwise after the button seat (`machine.ts:251`–`268`, `orderFrom` in
  `positions.ts:34`). If the button seat is dealt in, it gets the last card of each round. Under the
  dead-button rule the button can be a seat that is not dealt in, because the live table passes the
  blinds in rather than deriving them from the button (`blinds`, `apps/api/src/rooms/table.ts:595`;
  `resolveBlinds`, `machine.ts:126`). Then the order still starts after the button seat, and the
  button gets nothing. With `n` seats dealt in, position `p` goes to seat number `p mod n` in that
  order, counting from 0, so positions `0` to `2n − 1` are the hole cards.
- **Board.** The board comes next, from positions `2n` (flop) to `2n + 4` (river): three cards for
  the flop, one for the turn and one for the river (`machine.ts:49`, `:474`).
- **Burn cards.** There are none. No position is skipped, so no burn card is ever committed to or
  revealed.
- **Unused positions.** Positions after the last card dealt are never revealed.
- **What the reveal contains.** Each board position that was dealt, plus both hole positions of each
  seat that showed down (`machine.ts:543`). A hand that ends before the flop with no showdown
  reveals nothing at all. The positions are sorted and duplicates are removed (`commitment.ts:210`).

Here is an example: three seats, the button on seat 0, and seats 1 and 2 show down.

```text
deal order: 1, 2, 0
hole positions: seat 1 = 0, 3; seat 2 = 1, 4; seat 0 = 2, 5
board positions: 6, 7, 8, 9, 10
revealed positions: 0, 1, 3, 4, 6, 7, 8, 9, 10
```

Here is a dead button: seat 0 has the button but nobody in it, seat 4 is sitting out and seat 5 has
no chips.

```text
dealt in: 1, 2, 3
sitting out: 4
no chips: 5
button: 0
blinds: 1, 2
deal order: 1, 2, 3
hole positions: seat 1 = 0, 3; seat 2 = 1, 4; seat 3 = 2, 5
```

## Reveal on the wire

The hand-review response, `HandReviewResponse` (`packages/contracts/src/api-types.ts:429`), carries
`commitmentRoot`, `commitmentContext` and `reveal`. It also sends `buttonSeat`
(`packages/contracts/src/api-types.ts:437`), which pins which seat each hole card belongs to and is not
part of the hashed data, so a verifier takes it on the server's word. `reveal` is a `DeckReveal`
(`commitment.ts:61`) or `null`, and the contract types it as `unknown` (`reveal`,
`packages/contracts/src/api-types.ts:444`).
The server sends `null` (`checkReveal`, `apps/api/src/review/build-review.ts:361`) when the hand has
no stored reveal, and when the stored one fails its own checks: the wrong shape, another hand's root
or context, a complete reveal, or a malformed proof (`revealFromJson`,
`apps/api/src/review/build-review.ts:311`). A `null` reveal proves nothing either way, and
`verification.reason` says why it is missing. It is not the same as a reveal whose `cards` list is
empty, which is what a hand that ends before the flop with no showdown publishes. Each card in a
`DeckReveal` gives its `index` (the deck position), its `card` id, its `saltHex` and its `proof`.
`complete` is true only when all 52 positions are revealed. The engine only does that in
`revealEverything` (`commitment.ts:228`), which is an end-of-session audit and is never used to
publish a hand.

## Worked example

The salts here come from a recipe so that this page stays reproducible. In a real hand all 52 salts
come from the secure random source (`secure-random.ts:44`).

```text
context: room_1:42:hand_0042
deck: deck[i] = (7 × i) mod 52
salt: salt[i] = SHA-256(UTF-8("deck-format-example-salt-" ‖ decimal i))
revealed positions: 1
leaf 0 preimage: 0070726c2d6465636b2d763200000013726f6f6d5f313a34323a68616e645f3030343200000000d968f955a27f57ead1acee7574fe82197588fd863922808c6c7a4ee1916c548700
leaf 0: dd1b9c0ad7c2ecc19b266a3609b300bc1b489f6493b0d0b4f0ecb958a512d13d
padding leaf 52: c38c7af7b513cfa71c15fcb98bf8ebb2547e8d93ed34c92e37ec19a406dba102
root: 2ac2deea7e0d7e9472efacd007c7cf239f6507be937af6d04ff52439143c5c1d
```

Here is the reveal for position 1, which holds card 7 (`3s`). Its first sibling is leaf 0, and the
step table under [Proof](#proof) gives the order in which to hash the two:

```json
{
  "commitment": {
    "algorithm": "sha256",
    "version": "prl-deck-v2",
    "root": "2ac2deea7e0d7e9472efacd007c7cf239f6507be937af6d04ff52439143c5c1d",
    "context": "room_1:42:hand_0042"
  },
  "cards": [
    {
      "index": 1,
      "card": 7,
      "saltHex": "f385e7d0af6be8ae4b7042b121510fd3db02fca64f8ad9fa58d13837ccc298c1",
      "proof": [
        "dd1b9c0ad7c2ecc19b266a3609b300bc1b489f6493b0d0b4f0ecb958a512d13d",
        "e9c1c75289d0fbec671368382cb2d0bdc35c37990c2e83b1eb019f807cf8575e",
        "0f42554e5136a3a824ba11d2049805f3f38cd3278dfbc358c2f89053b640d15e",
        "f398d586d50b40e771d4b576b5f2d16ed81427a6777ee963249f80e0e38ca739",
        "014fd5f12d64f72e7c3b87fec881e403be08888d5f476bcb4a93adea4575d172",
        "65df44e59316475bbc2579b15a579c05faf451468717e8625d2cca54374115f7"
      ]
    }
  ],
  "complete": false
}
```

## What a valid proof shows

A valid proof shows that each revealed card was at its position before the first action. It does
not show that the deck was chosen fairly. The server picks both the deck and the salts, so it could
try many decks and commit to the one it prefers. That is an accepted risk; see ADR 0004 and
`docs/THREAT-MODEL.md` G1.

/**
 * The hand history index and two complete hand reviews, which the review screens render when the API
 * is unavailable. The two `HandReviewResponse` objects are `buildHandReview`'s own output over
 * hand-shaped rows (`pnpm run fixtures:regenerate`), so they follow the real rules:
 *
 *  1. Seat 1 in hand 0042 folded preflop and never showed, so `toReviewSeat` leaves its `holeCards`
 *     null even though the hand is over.
 *  2. Every decision by seat 1 or seat 2 carries `analysis: null`, because a Coach report needs the
 *     acting player's two cards.
 *  3. The Merkle roots, salts and sibling hashes were built by `commitToDeckOrder` and
 *     `revealPositions` over a fixed deck, so `CommitmentVerifier` returns `ok` in the browser. A
 *     fixture that showed the verifier failing would train a reviewer to accept a red result.
 *
 * `hand-0042` runs to a showdown, so the reveal proves the five board cards and the hole cards of each
 * seat that showed, and seals the rest. `hand-0041` ends preflop with everybody folding: its reveal is
 * EMPTY and verifies with `verifiedPositions: 0`, because proving more would reveal folded cards, the
 * leak the commitment scheme exists to prevent.
 *
 * The index rows with no matching review make the list longer than one page, and opening one lands on
 * the not-found state.
 *
 * The river raise in `hand-0042` is the table's third-of-the-pot size, which the Coach prices. That gives
 * the review a decision to point to, and the browser gates a row to measure.
 */

import type { HandListResponse, HandReviewResponse, HandSummary } from '@prl/contracts';

/** How many rows a page of history holds. Small enough that the fixture spans two pages. */
export const HAND_PAGE_SIZE = 6;

/** Hand 0042: five streets, a showdown, nine deck positions proved. */
export const REVIEW_HAND_SHOWDOWN: HandReviewResponse = {
  hand: {
    id: 'hand-0042',
    roomId: 'room-lab-01',
    handNumber: 42,
    startedAt: '2026-08-17T18:42:11.000Z',
    completedAt: '2026-08-17T18:43:58.000Z',
    board: ['Ah', '5h', '2c', '7d', 'Kh'],
    heroNet: 772,
    endedByFold: false,
    potTotal: 1534,
  },
  commitmentRoot: '9e1f07f25216506575ad44f62e0827411aadb092a9a1fe5352df3b69045b1612',
  commitmentContext: 'room-lab-01:42:hand-0042',
  buttonSeat: 0,
  forcedBets: [
    {
      seat: 0,
      amount: 0,
    },
    {
      seat: 1,
      amount: 10,
    },
    {
      seat: 2,
      amount: 20,
    },
  ],
  reveal: {
    commitment: {
      algorithm: 'sha256',
      version: 'prl-deck-v2',
      root: '9e1f07f25216506575ad44f62e0827411aadb092a9a1fe5352df3b69045b1612',
      context: 'room-lab-01:42:hand-0042',
    },
    cards: [
      {
        index: 1,
        card: 51,
        saltHex: 'd12c3d8aba295bdfff2b93071b6bd749b6dcab0cccacf0b4287fd2ee9a192c41',
        proof: [
          '881cd2735b55db2fd2bbdb57b429bd82797e19baf1bc722be9f93feebd5af794',
          'ac8d584c5984134bce21011cf893f704654e1425fb789bf9644b8f00bfb1bf2f',
          'c631304939802d984053d9a54b79af8917a9ae750f1a9fa876e5e4ed00c54573',
          'fd7b386006e6f8fe614d30a2a04ac23ab58ce8455d3a685ba3d3c58e0db8d43c',
          '4028ecc08c707122c3fa6f110091d1762861afab75abd981ff41099392f0e573',
          'fd6ecc7758e793acc7b8b616251a686f927ac68fea4738c5f68ec1f26d6bd74f',
        ],
      },
      {
        index: 2,
        card: 30,
        saltHex: 'bf9b42b2b4bb1c4503131b3b07511b07c0b671464a8af43ff9a2f01400ebcb89',
        proof: [
          '0b2ff9ae5fc212a374282503775a5e99dc5fc53635d8ebeb88b8c538feefdc0a',
          '7ff0a46ab12c9f9310c79cde32b92d8536e0876c9973b39898cea7de4d1adb47',
          'c631304939802d984053d9a54b79af8917a9ae750f1a9fa876e5e4ed00c54573',
          'fd7b386006e6f8fe614d30a2a04ac23ab58ce8455d3a685ba3d3c58e0db8d43c',
          '4028ecc08c707122c3fa6f110091d1762861afab75abd981ff41099392f0e573',
          'fd6ecc7758e793acc7b8b616251a686f927ac68fea4738c5f68ec1f26d6bd74f',
        ],
      },
      {
        index: 4,
        card: 45,
        saltHex: 'a52ddb3be9524e8724ff1b7ee0c7f51081b943e2f7fbab644b470b2587fb938e',
        proof: [
          'd6453d30a813a3a2bc5a70b8bbaf924934be779d64058ec9466b594abe5333bc',
          '62e2ba6f967d4c090c17042065eced36a068772a6a92205e2778c9865ad0d0ba',
          '70b778214e6998d6127b433f773b75ebb78f22a014755eff8aca316b23cf75fa',
          'fd7b386006e6f8fe614d30a2a04ac23ab58ce8455d3a685ba3d3c58e0db8d43c',
          '4028ecc08c707122c3fa6f110091d1762861afab75abd981ff41099392f0e573',
          'fd6ecc7758e793acc7b8b616251a686f927ac68fea4738c5f68ec1f26d6bd74f',
        ],
      },
      {
        index: 5,
        card: 26,
        saltHex: 'd958350b275a0298969965a919b536aeb283bdadca473525d723a1c478412006',
        proof: [
          '3173e7c64a132ecfc86c17d7db4dafa3e02d6e6fd86ebf8b58dc90aa04c0e222',
          '62e2ba6f967d4c090c17042065eced36a068772a6a92205e2778c9865ad0d0ba',
          '70b778214e6998d6127b433f773b75ebb78f22a014755eff8aca316b23cf75fa',
          'fd7b386006e6f8fe614d30a2a04ac23ab58ce8455d3a685ba3d3c58e0db8d43c',
          '4028ecc08c707122c3fa6f110091d1762861afab75abd981ff41099392f0e573',
          'fd6ecc7758e793acc7b8b616251a686f927ac68fea4738c5f68ec1f26d6bd74f',
        ],
      },
      {
        index: 6,
        card: 50,
        saltHex: '1bc800b32772e98f0baaa7a1271c2a30e6f2079c5e6c694c72dd6d1480147c35',
        proof: [
          '26bbd3f1b878691ce06e1eb70d6bc16b920640aad27b4afa08037986ae5ce657',
          '1a234015947636490d04befce65f07e12fb6399c6e92ded36f1797f1329a3b21',
          '70b778214e6998d6127b433f773b75ebb78f22a014755eff8aca316b23cf75fa',
          'fd7b386006e6f8fe614d30a2a04ac23ab58ce8455d3a685ba3d3c58e0db8d43c',
          '4028ecc08c707122c3fa6f110091d1762861afab75abd981ff41099392f0e573',
          'fd6ecc7758e793acc7b8b616251a686f927ac68fea4738c5f68ec1f26d6bd74f',
        ],
      },
      {
        index: 7,
        card: 14,
        saltHex: 'e99c6b97c532948dd9fd4c48f55037505e8393f78cb878eebdfc856b860ebde7',
        proof: [
          '567371398e1700400b9f49eeca81824cf12f056b2368450340a572a5497a0175',
          '1a234015947636490d04befce65f07e12fb6399c6e92ded36f1797f1329a3b21',
          '70b778214e6998d6127b433f773b75ebb78f22a014755eff8aca316b23cf75fa',
          'fd7b386006e6f8fe614d30a2a04ac23ab58ce8455d3a685ba3d3c58e0db8d43c',
          '4028ecc08c707122c3fa6f110091d1762861afab75abd981ff41099392f0e573',
          'fd6ecc7758e793acc7b8b616251a686f927ac68fea4738c5f68ec1f26d6bd74f',
        ],
      },
      {
        index: 8,
        card: 0,
        saltHex: '0e51c438f62a92e8ee8c1b576cf428675526efa0dcf49c19b15f61e1673a05a2',
        proof: [
          'dd204a08c491b1689b12c6d4066688c2948cdbc84dc2eb275efd51b6b4d167d3',
          '805aa20dbce97bda462c0eab2b6e4f07ad68c7b21ba2774126dccdfdb71de61a',
          '49d35dfd44baeece0880d93f7e2af4dfd65e514c83dbbec80cc007e3e34b6827',
          '9d8a81e042b15c78c0ae5e6a2e623c7c85628581b2db4798b9bb19621d1347c6',
          '4028ecc08c707122c3fa6f110091d1762861afab75abd981ff41099392f0e573',
          'fd6ecc7758e793acc7b8b616251a686f927ac68fea4738c5f68ec1f26d6bd74f',
        ],
      },
      {
        index: 9,
        card: 21,
        saltHex: '7dfb43840cbafbbb464427b68d365a5bddf100d3fac24849d3bbfcd6481dd4d4',
        proof: [
          '41e9025f5e1dbe1d1bfb12d998a3e46ad0793c7eab7af26c2853351271a98d75',
          '805aa20dbce97bda462c0eab2b6e4f07ad68c7b21ba2774126dccdfdb71de61a',
          '49d35dfd44baeece0880d93f7e2af4dfd65e514c83dbbec80cc007e3e34b6827',
          '9d8a81e042b15c78c0ae5e6a2e623c7c85628581b2db4798b9bb19621d1347c6',
          '4028ecc08c707122c3fa6f110091d1762861afab75abd981ff41099392f0e573',
          'fd6ecc7758e793acc7b8b616251a686f927ac68fea4738c5f68ec1f26d6bd74f',
        ],
      },
      {
        index: 10,
        card: 46,
        saltHex: '519dd5b4c72bdbf740362f9d0e1acdfcef44939a7a1726dd4dacd6b77efd4823',
        proof: [
          '8db1c27107e940f4b407d419a704e23e9f06867a260b92a515359f5eaaa1e303',
          '393aa49f512fa0c57fed09e246f1e478c7995644f0c374def817b5e2d2f962ea',
          '49d35dfd44baeece0880d93f7e2af4dfd65e514c83dbbec80cc007e3e34b6827',
          '9d8a81e042b15c78c0ae5e6a2e623c7c85628581b2db4798b9bb19621d1347c6',
          '4028ecc08c707122c3fa6f110091d1762861afab75abd981ff41099392f0e573',
          'fd6ecc7758e793acc7b8b616251a686f927ac68fea4738c5f68ec1f26d6bd74f',
        ],
      },
    ],
    complete: false,
  },
  verification: {
    ok: true,
    verifiedPositions: 9,
  },
  seats: [
    {
      seat: 0,
      displayName: 'You',
      isBot: false,
      startingStack: 1000,
      net: 772,
      holeCards: ['9h', '8h'],
      showedDown: true,
    },
    {
      seat: 1,
      displayName: 'Ledger',
      isBot: true,
      startingStack: 1000,
      net: -10,
      holeCards: null,
      showedDown: false,
    },
    {
      seat: 2,
      displayName: 'Quartile',
      isBot: true,
      startingStack: 1000,
      net: -762,
      holeCards: ['As', 'Kd'],
      showedDown: true,
    },
  ],
  showdownWinners: [0],
  decisions: [
    {
      sequence: 1,
      street: 'preflop',
      seat: 0,
      action: 'raise',
      to: 60,
      amountPaid: 60,
      potBefore: 30,
      wasAutomatic: false,
      automaticReason: null,
      analysis: {
        street: 'preflop',
        potTotal: 30,
        toCall: 20,
        outs: null,
        equity: {
          heroEquity: 0.29949999999999993,
          method: 'monte-carlo',
          trials: 2000,
          confidenceHalfWidthPoints: 1.9971504457480103,
          ruleOfThumb: null,
          perPlayer: [
            {
              label: 'you',
              equity: 0.29949999999999993,
              win: 0.2955,
              tie: 0.0095,
            },
            {
              label: 'Ledger',
              equity: 0.342,
              win: 0.3275,
              tie: 0.0305,
            },
            {
              label: 'Quartile',
              equity: 0.3585,
              win: 0.345,
              tie: 0.0285,
            },
          ],
        },
        potOdds: {
          pot: 30,
          toCall: 20,
          breakEvenEquity: 0.4,
          oddsRatio: 1.5,
          equitySurplus: -0.10050000000000009,
          summary:
            'Calling costs 20 to win the 30 in the pot. You break even with an average share of 40.0% of the pot after your call. The starting guide does not set your share against this price, because the share assumes every opponent stays in with a top 40% hand.',
          explanation:
            'Calling costs 20 to win the 30 in the middle, which does not count your own call. You break even at 20 / (30 + 20) = 40.0% equity. 1 player after you has yet to match the bet. Your equity assumes they stay to the showdown, but this price leaves out their chips. If they call too, you play for 60 and need 33.3%. A raise behind you is not modelled, and it can cost the whole call. The starting guide does not set your share against this price, because the share assumes every opponent stays in with a top 40% hand.',
        },
        candidates: [
          {
            action: 'fold',
            cost: 0,
            ev: 0,
            derivation:
              'EV(fold) = 0 chips. Folding is the zero point: chips already in the pot are gone either way.',
          },
          {
            action: 'call',
            to: 20,
            cost: 20,
            ev: -5.025000000000004,
            derivation: 'EV(call) = equity x (pot + call) - call = 0.2995 x (30 + 20) - 20 = -5.03 chips.',
            potShareIfCalled: 0.29949999999999993,
          },
          {
            action: 'raise',
            to: 40,
            cost: 40,
            ev: 2.020749999999996,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.35 x 30 + 0.65 x [ 0.2995 x (30 + 20 + 2 x 20) - 40 ] = 10.5 + (-8.48) = 2.02 chips. Risks 40 to win 30. Raising by 20 is the smallest raise allowed: 40% of the 50 in the middle once you call. A caller needs 22.2% equity to break even on the extra 20. To stop a raise this size profiting as a bluff, they have to keep playing at least 42.9% of their range.',
            foldEquityAssumed: 0.35,
            potShareIfCalled: 0.29949999999999993,
          },
          {
            action: 'raise',
            to: 45,
            cost: 45,
            ev: 0.717499999999994,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.35 x 30 + 0.65 x [ 0.2995 x (30 + 20 + 2 x 25) - 45 ] = 10.5 + (-9.78) = 0.72 chips. Risks 45 to win 30. Raising by 25 is the ½-pot size: 50% of the 50 in the middle once you call. A caller needs 25% equity to break even on the extra 25. To stop a raise this size profiting as a bluff, they have to keep playing at least 40% of their range.',
            foldEquityAssumed: 0.35,
            potShareIfCalled: 0.29949999999999993,
          },
          {
            action: 'raise',
            to: 53,
            cost: 53,
            ev: -1.3677000000000064,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.35 x 30 + 0.65 x [ 0.2995 x (30 + 20 + 2 x 33) - 53 ] = 10.5 + (-11.87) = -1.37 chips. Risks 53 to win 30. Raising by 33 is the ⅔-pot size: 66% of the 50 in the middle once you call. A caller needs 28.4% equity to break even on the extra 33. To stop a raise this size profiting as a bluff, they have to keep playing at least 36.1% of their range.',
            foldEquityAssumed: 0.35,
            potShareIfCalled: 0.29949999999999993,
          },
          {
            action: 'raise',
            to: 70,
            cost: 70,
            ev: -5.798750000000005,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.35 x 30 + 0.65 x [ 0.2995 x (30 + 20 + 2 x 50) - 70 ] = 10.5 + (-16.3) = -5.8 chips. Risks 70 to win 30. Raising by 50 is the pot-sized size: 100% of the 50 in the middle once you call. A caller needs 33.3% equity to break even on the extra 50. To stop a raise this size profiting as a bluff, they have to keep playing at least 30% of their range.',
            foldEquityAssumed: 0.35,
            potShareIfCalled: 0.29949999999999993,
          },
          {
            action: 'raise',
            to: 1000,
            cost: 1000,
            ev: -248.20325000000008,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.35 x 30 + 0.65 x [ 0.2995 x (30 + 20 + 2 x 980) - 1,000 ] = 10.5 + (-258.7) = -248.2 chips. Risks 1,000 to win 30. Raising by 980 puts your whole remaining stack in. A caller needs 48.8% equity to break even on the extra 980. To stop a raise this size profiting as a bluff, they have to keep playing at least 2.9% of their range.',
            foldEquityAssumed: 0.35,
            potShareIfCalled: 0.29949999999999993,
            allIn: true,
          },
        ],
        suggestion: {
          action: 'fold',
          confidence: 'low',
          basis: 'starting-guide',
          plain:
            'Starting guide: fold. Your hand is in the top 49% of starting hands. With 2 other players still in, the guide plays the top 29%.',
          reason:
            'This is a rule of thumb, not a calculation. It plays a hand that is more likely than not the strongest among the players still in.',
          whatWouldChangeIt: [
            'Fewer players still in means the guide plays more hands.',
            'The ranking is all-in strength against a random hand. It undervalues small pairs and suited connected cards.',
            'If the break-even share were 15% or less, the price would decide and not the guide.',
            'The guide does not know how these players play.',
          ],
        },
        stackContext: {
          effectiveStack: 1000,
          spr: 33.333333333333336,
          potOddsOfferedByPotSizedBet: 0.3333333333333333,
          explanation:
            'Chips already bet this street are still in play. The deepest opponent has 990 behind and 10 more than you in front of them, so 1,000 can still come against you. Yours is the shorter stack: you have 1,000 and the deepest opponent has 1,000, so at most 1,000 can change hands with any one opponent. Each of the 2 opponents has its own effective stack, the smaller of yours and theirs. 1,000 is the largest of them, and the most you can lose. SPR = effective stack / pot = 1,000 / 30 = 33.33. There are 33.33 pots behind, which is the "very-high" band. Almost all of the money is still behind. A later mistake can cost far more than what is in the pot now. SPR shapes the decision but does not settle it: your hand, their range and position still matter.',
        },
        assumptions: [
          'The starting guide assumes each of the 2 other players holds any two cards.',
          'The rest of this list is for your share and the units figures.',
          'Your share assumes no more betting before the showdown.',
          'You hold exactly 9h8h.',
          'Ledger and Quartile each hold one of 500 two-card combinations from the strongest 40%, each equally likely.',
          'Bet and raise figures assume everyone else folds to them 35% of the time. That is a guess, not a measurement. You can change it in the Scenario Lab.',
          'Folding counts as zero: units already in the pot are gone either way.',
          'The review assumes what the live Coach assumed: each opponent holds one of the strongest 40% of starting hands. That is a guess, not a read of their cards.',
        ],
        uncertainty: {
          method: 'monte-carlo',
          summary: 'An estimate from 2,000 random deals.',
          confidenceInterval: {
            level: 0.95,
            halfWidthPoints: 1.9971504457480103,
          },
          limitations: [
            'Betting on later rounds, and what you could win or lose there.',
            'How opponents really play: every hand they could hold counts the same.',
            'A raise from the player yet to match the bet, which could cost the whole call.',
            'Folds before the showdown: your share assumes every opponent stays.',
          ],
        },
        teachingNotes: [
          'The pot is laying you 1.5 to 1, so you need 40.0% to break even on a call. That number depends only on the price, not on your cards.',
          'At an SPR of 33.3 there is a lot of money left behind. Hands that can keep improving are worth more than they look now.',
          'The ½-pot raise to 45 risks 45 to win 30. To break even it would need to win uncontested 33% of the time, counting your 29.9% equity when called. With no equity when called, it would need 45 / (30 + 45) = 60%.',
        ],
      },
    },
    {
      sequence: 2,
      street: 'preflop',
      seat: 1,
      action: 'fold',
      to: null,
      amountPaid: 0,
      potBefore: 90,
      wasAutomatic: false,
      automaticReason: null,
      analysis: null,
    },
    {
      sequence: 3,
      street: 'preflop',
      seat: 2,
      action: 'call',
      to: 60,
      amountPaid: 40,
      potBefore: 90,
      wasAutomatic: false,
      automaticReason: null,
      analysis: null,
    },
    {
      sequence: 4,
      street: 'flop',
      seat: 2,
      action: 'bet',
      to: 65,
      amountPaid: 65,
      potBefore: 130,
      wasAutomatic: false,
      automaticReason: null,
      analysis: null,
    },
    {
      sequence: 5,
      street: 'flop',
      seat: 0,
      action: 'call',
      to: 65,
      amountPaid: 65,
      potBefore: 195,
      wasAutomatic: false,
      automaticReason: null,
      analysis: {
        street: 'flop',
        potTotal: 195,
        toCall: 65,
        outs: {
          standing: 'behind',
          clean: 8,
          dirty: 7,
          total: 15,
          cleanCards: ['Kh', 'Qh', 'Jh', '7h', 'Th', '6h', '3h', '4h'],
          dirtyCards: ['2h', '8d', '8s', '8c', '9d', '9s', '9c'],
          explanation:
            'On Ah 5h 2c you hold 9h 8h: high card ace, nine eight kickers. That is 45% equity against the strongest 40% (436 combinations still possible). Of the 47 cards that can come next, 8 are clean and 7 are dirty: 15 outs in total. Clean means at least 90% equity after the card. Dirty means above 50% but below 90%, so a card that only splits the pot is not an out.',
        },
        equity: {
          heroEquity: 0.4456456769530164,
          method: 'exact-enumeration',
          trials: 431640,
          confidenceHalfWidthPoints: null,
          ruleOfThumb: {
            estimate: 0.32,
            errorPoints: 0.5476410730804773,
            note: 'That is 8 clean outs with two cards to come, times 4. The exact chance of one of them arriving is 1 - (39/47) x (38/46) = 31.5%. The shortcut overstates a little: fine as a rough read, but not for a close call. The shortcut counts clean outs only, not the 7 dirty outs. Hitting an out is not the same as winning, so neither figure is your equity.',
          },
          perPlayer: [
            {
              label: 'you',
              equity: 0.4456456769530164,
              win: 0.43936845519414325,
              tie: 0.01255444351774627,
            },
            {
              label: 'Quartile',
              equity: 0.5543543230469836,
              win: 0.5480771012881105,
              tie: 0.01255444351774627,
            },
          ],
        },
        potOdds: {
          pot: 195,
          toCall: 65,
          breakEvenEquity: 0.25,
          oddsRatio: 3,
          equitySurplus: 0.19564567695301638,
          summary:
            'Calling costs 65 to win the 195 in the pot. You break even with an average share of 25.0% of the pot after your call. Yours is 44.6%, 19.6 points more.',
          explanation:
            'Calling costs 65 to win the 195 in the middle, which does not count your own call. You break even at 65 / (195 + 65) = 25.0% equity. Below that, calling loses over many hands like this one, and above it a call gains. Your 44.6% clears it by 19.6 points.',
        },
        candidates: [
          {
            action: 'fold',
            cost: 0,
            ev: 0,
            derivation:
              'EV(fold) = 0 chips. Folding is the zero point: chips already in the pot are gone either way.',
          },
          {
            action: 'call',
            to: 65,
            cost: 65,
            ev: 50.86787600778426,
            derivation: 'EV(call) = equity x (pot + call) - call = 0.4456 x (195 + 65) - 65 = 50.87 chips.',
            potShareIfCalled: 0.4456456769530164,
          },
          {
            action: 'raise',
            to: 130,
            cost: 130,
            ev: 76.91937725882678,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.2431 x 195 + 0.7569 x [ 0.4333 x (195 + 65 + 2 x 65) - 130 ] = 47.41 + 29.51 = 76.92 chips. Risks 130 to win 195. Raising by 65 is the smallest raise allowed: 25% of the 260 in the middle once you call. A caller needs 16.7% equity to break even on the extra 65. To stop a raise this size profiting as a bluff, they have to keep playing at least 60% of their range.',
            foldEquityAssumed: 0.24311926605504586,
            potShareIfCalled: 0.43330884603611874,
            continuingShare: 0.7568807339449541,
          },
          {
            action: 'raise',
            to: 152,
            cost: 152,
            ev: 79.39361041608748,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.2798 x 195 + 0.7202 x [ 0.4297 x (195 + 65 + 2 x 87) - 152 ] = 54.56 + 24.83 = 79.39 chips. Risks 152 to win 195. Raising by 87 is the ⅓-pot size: 33.5% of the 260 in the middle once you call. A caller needs 20% equity to break even on the extra 87. To stop a raise this size profiting as a bluff, they have to keep playing at least 56.2% of their range.',
            foldEquityAssumed: 0.2798165137614679,
            potShareIfCalled: 0.42966930451006885,
            continuingShare: 0.7201834862385321,
          },
          {
            action: 'raise',
            to: 195,
            cost: 195,
            ev: 79.47817625799277,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.3165 x 195 + 0.6835 x [ 0.425 x (195 + 65 + 2 x 130) - 195 ] = 61.72 + 17.76 = 79.48 chips. Risks 195 to win 195. Raising by 130 is the ½-pot size: 50% of the 260 in the middle once you call. A caller needs 25% equity to break even on the extra 130. To stop a raise this size profiting as a bluff, they have to keep playing at least 50% of their range.',
            foldEquityAssumed: 0.3165137614678899,
            potShareIfCalled: 0.4249644091925971,
            continuingShare: 0.6834862385321101,
          },
          {
            action: 'raise',
            to: 238,
            cost: 238,
            ev: 79.35317625799276,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.3532 x 195 + 0.6468 x [ 0.4195 x (195 + 65 + 2 x 173) - 238 ] = 68.88 + 10.48 = 79.35 chips. Risks 238 to win 195. Raising by 173 is the ⅔-pot size: 66.5% of the 260 in the middle once you call. A caller needs 28.5% equity to break even on the extra 173. To stop a raise this size profiting as a bluff, they have to keep playing at least 45% of their range.',
            foldEquityAssumed: 0.3532110091743119,
            potShareIfCalled: 0.4194695178737732,
            continuingShare: 0.6467889908256881,
          },
          {
            action: 'raise',
            to: 325,
            cost: 325,
            ev: 83.54406449819294,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.445 x 195 + 0.555 x [ 0.4092 x (195 + 65 + 2 x 260) - 325 ] = 86.77 + (-3.22) = 83.54 chips. Risks 325 to win 195. Raising by 260 is the pot-sized size: 100% of the 260 in the middle once you call. A caller needs 33.3% equity to break even on the extra 260. To stop a raise this size profiting as a bluff, they have to keep playing at least 37.5% of their range.',
            foldEquityAssumed: 0.44495412844036697,
            potShareIfCalled: 0.40922447616662494,
            continuingShare: 0.555045871559633,
          },
          {
            action: 'raise',
            to: 940,
            cost: 940,
            ev: 65.78648874061719,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.6835 x 195 + 0.3165 x [ 0.3616 x (195 + 65 + 2 x 875) - 940 ] = 133.28 + (-67.49) = 65.79 chips. Risks 940 to win 195. Raising by 875 puts your whole remaining stack in. A caller needs 43.5% equity to break even on the extra 875. To stop a raise this size profiting as a bluff, they have to keep playing at least 17.2% of their range.',
            foldEquityAssumed: 0.6834862385321101,
            potShareIfCalled: 0.36157224418093986,
            continuingShare: 0.3165137614678899,
            allIn: true,
          },
        ],
        suggestion: {
          action: 'call',
          sizeRange: {
            min: 65,
            max: 65,
          },
          confidence: 'moderate',
          plain: 'Call. It costs 65 units and you win often enough to pay for it.',
          reason:
            'Calling is ahead by 8.7 units over raising to 130 (both against the hands that call it). Raising to 325 looks better only because it assumes the weakest 44% of the range folds. That is a guess.',
          whatWouldChangeIt: [
            'A wider opponent range would raise your equity and can flip a fold into a call.',
            'A narrower, stronger range does the opposite.',
            '7 of your 15 outs are dirty, so counting all 15 overstates your chances.',
            'The gap to raising to 130 (both against the hands that call it) is only 8.7 units. That is under a big blind, so the lead is small.',
          ],
        },
        stackContext: {
          effectiveStack: 940,
          spr: 4.82051282051282,
          potOddsOfferedByPotSizedBet: 0.3333333333333333,
          explanation:
            'Chips already bet this street are still in play. The deepest opponent has 875 behind and 65 more than you in front of them, so 940 can still come against you. Yours is the shorter stack: you have 940 and the deepest opponent has 940, so at most 940 can change hands. SPR = effective stack / pot = 940 / 195 = 4.82. There are 4.82 pots behind, which is the "medium" band. A bet and a raise, or two streets of betting, gets the stacks in. That leaves room for about one more decision after this one. SPR shapes the decision but does not settle it: your hand, their range and position still matter.',
        },
        assumptions: [
          'Your share assumes no more betting before the showdown.',
          'You hold exactly 9h8h.',
          'Quartile holds one of 436 two-card combinations from the strongest 40%, each equally likely.',
          'Bet and raise figures assume only the strongest hands on this board call, and more fold to bigger bets. That is a guess, not a measurement.',
          'Folding counts as zero: units already in the pot are gone either way.',
          'The review assumes what the live Coach assumed: each opponent holds one of the strongest 40% of starting hands. That is a guess, not a read of their cards.',
        ],
        uncertainty: {
          method: 'exact-enumeration',
          summary: 'An exact count over the opponent range and every board to come: 431,640 showdowns.',
          confidenceInterval: null,
          limitations: [
            'Betting on later rounds, and what you could win or lose there.',
            'How opponents really play: every hand they could hold counts the same.',
            'Other cut-offs for clean and dirty, which the Coach chose.',
          ],
        },
        teachingNotes: [
          'The pot is laying you 3.0 to 1, so you need 25.0% to break even on a call. That number depends only on the price, not on your cards.',
          'Your 15 outs split into 8 clean and 7 dirty. A card that improves you does not always win the hand. After a dirty one, a hand they can hold can still beat or tie you by the river.',
          'The rule of 2 and 4 gives 32% for your 8 clean outs, 0.5 points over the exact chance of hitting one of them. Your equity is 44.6%, a different question: hitting is not winning.',
          'A profitable call can still lose more often than it wins: you are under 50%, but the price asks for less. Losing this hand would not make the call wrong.',
          'The ½-pot raise to 195 risks 195 to win 195. It is already break-even or better when called, so it does not need to win uncontested at all.',
        ],
      },
    },
    {
      sequence: 6,
      street: 'turn',
      seat: 2,
      action: 'bet',
      to: 130,
      amountPaid: 130,
      potBefore: 260,
      wasAutomatic: false,
      automaticReason: null,
      analysis: null,
    },
    {
      sequence: 7,
      street: 'turn',
      seat: 0,
      action: 'call',
      to: 130,
      amountPaid: 130,
      potBefore: 390,
      wasAutomatic: false,
      automaticReason: null,
      analysis: {
        street: 'turn',
        potTotal: 390,
        toCall: 130,
        outs: {
          standing: 'behind',
          clean: 12,
          dirty: 6,
          total: 18,
          cleanCards: ['6c', '6d', '6s', 'Kh', 'Qh', 'Jh', 'Th', '6h', '3h', '4h', '7h', '2h'],
          dirtyCards: ['8c', '8d', '8s', '9c', '9d', '9s'],
          explanation:
            'On Ah 5h 2c 7d you hold 9h 8h: high card ace, nine eight kickers. That is 33% equity against the strongest 40% (424 combinations still possible). Of the 46 cards that can come next, 12 are clean and 6 are dirty: 18 outs in total. Clean means at least 90% equity after the card. Dirty means above 50% but below 90%, so a card that only splits the pot is not an out.',
        },
        equity: {
          heroEquity: 0.3284198113207547,
          method: 'exact-enumeration',
          trials: 18656,
          confidenceHalfWidthPoints: null,
          ruleOfThumb: {
            estimate: 0.24,
            errorPoints: -2.086956521739129,
            note: 'That is 12 clean outs with one card to come, times 2. The exact chance of one of them arriving is 12/46 = 26.1%. The shortcut understates by enough to flip a close call, so use the exact figure. The shortcut counts clean outs only, not the 6 dirty outs. Hitting an out is not the same as winning, so neither figure is your equity.',
          },
          perPlayer: [
            {
              label: 'you',
              equity: 0.3284198113207547,
              win: 0.3284198113207547,
              tie: 0,
            },
            {
              label: 'Quartile',
              equity: 0.6715801886792453,
              win: 0.6715801886792453,
              tie: 0,
            },
          ],
        },
        potOdds: {
          pot: 390,
          toCall: 130,
          breakEvenEquity: 0.25,
          oddsRatio: 3,
          equitySurplus: 0.0784198113207547,
          summary:
            'Calling costs 130 to win the 390 in the pot. You break even with an average share of 25.0% of the pot after your call. Yours is 32.8%, 7.8 points more.',
          explanation:
            'Calling costs 130 to win the 390 in the middle, which does not count your own call. You break even at 130 / (390 + 130) = 25.0% equity. Below that, calling loses over many hands like this one, and above it a call gains. Your 32.8% clears it by 7.8 points.',
        },
        candidates: [
          {
            action: 'fold',
            cost: 0,
            ev: 0,
            derivation:
              'EV(fold) = 0 chips. Folding is the zero point: chips already in the pot are gone either way.',
          },
          {
            action: 'call',
            to: 130,
            cost: 130,
            ev: 40.778301886792434,
            derivation: 'EV(call) = equity x (pot + call) - call = 0.3284 x (390 + 130) - 130 = 40.78 chips.',
            potShareIfCalled: 0.3284198113207547,
          },
          {
            action: 'raise',
            to: 260,
            cost: 260,
            ev: 81.0548885077187,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.2311 x 390 + 0.7689 x [ 0.3182 x (390 + 130 + 2 x 130) - 260 ] = 90.14 + (-9.09) = 81.05 chips. Risks 260 to win 390. Raising by 130 is the smallest raise allowed: 25% of the 520 in the middle once you call. A caller needs 16.7% equity to break even on the extra 130. To stop a raise this size profiting as a bluff, they have to keep playing at least 60% of their range.',
            foldEquityAssumed: 0.23113207547169812,
            potShareIfCalled: 0.3181818181818182,
            continuingShare: 0.7688679245283019,
          },
          {
            action: 'raise',
            to: 303,
            cost: 303,
            ev: 82.51104202401372,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.2689 x 390 + 0.7311 x [ 0.3146 x (390 + 130 + 2 x 173) - 303 ] = 104.86 + (-22.35) = 82.51 chips. Risks 303 to win 390. Raising by 173 is the ⅓-pot size: 33.3% of the 520 in the middle once you call. A caller needs 20% equity to break even on the extra 173. To stop a raise this size profiting as a bluff, they have to keep playing at least 56.3% of their range.',
            foldEquityAssumed: 0.2688679245283019,
            potShareIfCalled: 0.31458944281524925,
            continuingShare: 0.7311320754716981,
          },
          {
            action: 'raise',
            to: 390,
            cost: 390,
            ev: 73.80789022298453,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.3066 x 390 + 0.6934 x [ 0.3115 x (390 + 130 + 2 x 260) - 390 ] = 119.58 + (-45.77) = 73.81 chips. Risks 390 to win 390. Raising by 260 is the ½-pot size: 50% of the 520 in the middle once you call. A caller needs 25% equity to break even on the extra 260. To stop a raise this size profiting as a bluff, they have to keep playing at least 50% of their range.',
            foldEquityAssumed: 0.30660377358490565,
            potShareIfCalled: 0.3115337043908472,
            continuingShare: 0.6933962264150944,
          },
          {
            action: 'raise',
            to: 477,
            cost: 477,
            ev: 77.10891938250425,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.3632 x 390 + 0.6368 x [ 0.3094 x (390 + 130 + 2 x 347) - 477 ] = 141.65 + (-64.54) = 77.11 chips. Risks 477 to win 390. Raising by 347 is the ⅔-pot size: 66.7% of the 520 in the middle once you call. A caller needs 28.6% equity to break even on the extra 347. To stop a raise this size profiting as a bluff, they have to keep playing at least 45% of their range.',
            foldEquityAssumed: 0.3632075471698113,
            potShareIfCalled: 0.3094276094276094,
            continuingShare: 0.6367924528301887,
          },
          {
            action: 'raise',
            to: 650,
            cost: 650,
            ev: 67.95454545454537,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.4387 x 390 + 0.5613 x [ 0.2989 x (390 + 130 + 2 x 520) - 650 ] = 171.08 + (-103.13) = 67.95 chips. Risks 650 to win 390. Raising by 520 is the pot-sized size: 100% of the 520 in the middle once you call. A caller needs 33.3% equity to break even on the extra 520. To stop a raise this size profiting as a bluff, they have to keep playing at least 37.5% of their range.',
            foldEquityAssumed: 0.4386792452830188,
            potShareIfCalled: 0.2988922841864018,
            continuingShare: 0.5613207547169812,
          },
          {
            action: 'raise',
            to: 875,
            cost: 875,
            ev: 55.88979416809602,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.5189 x 390 + 0.4811 x [ 0.2839 x (390 + 130 + 2 x 745) - 875 ] = 202.36 + (-146.47) = 55.89 chips. Risks 875 to win 390. Raising by 745 puts your whole remaining stack in. A caller needs 37.1% equity to break even on the extra 745. To stop a raise this size profiting as a bluff, they have to keep playing at least 30.8% of their range.',
            foldEquityAssumed: 0.5188679245283019,
            potShareIfCalled: 0.28386809269162205,
            continuingShare: 0.4811320754716981,
            allIn: true,
          },
        ],
        suggestion: {
          action: 'call',
          sizeRange: {
            min: 130,
            max: 130,
          },
          confidence: 'reasonable',
          plain: 'Call. It costs 130 units and you win often enough to pay for it.',
          reason:
            'Calling is ahead by 40.8 units over folding. Raising to 303 looks better only because it assumes the weakest 27% of the range folds. That is a guess.',
          whatWouldChangeIt: [
            'A wider opponent range would raise your equity and can flip a fold into a call.',
            'A narrower, stronger range does the opposite.',
            '6 of your 18 outs are dirty, so counting all 18 overstates your chances.',
          ],
        },
        stackContext: {
          effectiveStack: 875,
          spr: 2.2435897435897436,
          potOddsOfferedByPotSizedBet: 0.3333333333333333,
          explanation:
            'Chips already bet this street are still in play. The deepest opponent has 745 behind and 130 more than you in front of them, so 875 can still come against you. Yours is the shorter stack: you have 875 and the deepest opponent has 875, so at most 875 can change hands. SPR = effective stack / pot = 875 / 390 = 2.24. There are 2.24 pots behind, which is the "low" band. One or two called bets put the stacks in, each pot-sized or an all-in for less. The question on this street is whether you are committing. SPR shapes the decision but does not settle it: your hand, their range and position still matter.',
        },
        assumptions: [
          'Your share assumes no more betting before the showdown.',
          'You hold exactly 9h8h.',
          'Quartile holds one of 424 two-card combinations from the strongest 40%, each equally likely.',
          'Bet and raise figures assume only the strongest hands on this board call, and more fold to bigger bets. That is a guess, not a measurement.',
          'Folding counts as zero: units already in the pot are gone either way.',
          'The review assumes what the live Coach assumed: each opponent holds one of the strongest 40% of starting hands. That is a guess, not a read of their cards.',
        ],
        uncertainty: {
          method: 'exact-enumeration',
          summary: 'An exact count over the opponent range and every board to come: 18,656 showdowns.',
          confidenceInterval: null,
          limitations: [
            'Betting on later rounds, and what you could win or lose there.',
            'How opponents really play: every hand they could hold counts the same.',
            'Other cut-offs for clean and dirty, which the Coach chose.',
          ],
        },
        teachingNotes: [
          'The pot is laying you 3.0 to 1, so you need 25.0% to break even on a call. That number depends only on the price, not on your cards.',
          'Your 18 outs split into 12 clean and 6 dirty. A card that improves you does not always win the hand. The next card is the river, and on a dirty one a hand they can hold still beats or ties you.',
          'The rule of 2 and 4 gives 24% for your 12 clean outs, 2.1 points under the exact chance of hitting one of them. Your equity is 32.8%, a different question: hitting is not winning.',
          'At an SPR of 2.2 the stacks are shallow enough that a called pot-sized bet leaves less behind than the pot will then hold. So the decision to commit is effectively made now.',
          'A profitable call can still lose more often than it wins: you are under 50%, but the price asks for less. Losing this hand would not make the call wrong.',
          'The ½-pot raise to 390 risks 390 to win 390. To break even it would need to win uncontested 14% of the time, counting your 31.2% equity when called. With no equity when called, it would need 390 / (390 + 390) = 50%.',
        ],
      },
    },
    {
      sequence: 8,
      street: 'river',
      seat: 2,
      action: 'bet',
      to: 200,
      amountPaid: 200,
      potBefore: 520,
      wasAutomatic: false,
      automaticReason: null,
      analysis: null,
    },
    {
      sequence: 9,
      street: 'river',
      seat: 0,
      action: 'raise',
      to: 507,
      amountPaid: 507,
      potBefore: 720,
      wasAutomatic: false,
      automaticReason: null,
      analysis: {
        street: 'river',
        potTotal: 720,
        toCall: 200,
        outs: null,
        equity: {
          heroEquity: 0.984375,
          method: 'exact-enumeration',
          trials: 384,
          confidenceHalfWidthPoints: null,
          ruleOfThumb: null,
          perPlayer: [
            {
              label: 'you',
              equity: 0.984375,
              win: 0.984375,
              tie: 0,
            },
            {
              label: 'Quartile',
              equity: 0.015625,
              win: 0.015625,
              tie: 0,
            },
          ],
        },
        potOdds: {
          pot: 720,
          toCall: 200,
          breakEvenEquity: 0.21739130434782608,
          oddsRatio: 3.6,
          equitySurplus: 0.766983695652174,
          summary:
            'Calling costs 200 to win the 720 in the pot. You break even with an average share of 21.7% of the pot after your call. Yours is 98.4%, 76.7 points more.',
          explanation:
            'Calling costs 200 to win the 720 in the middle, which does not count your own call. You break even at 200 / (720 + 200) = 21.7% equity. Below that, calling loses over many hands like this one, and above it a call gains. Your 98.4% clears it by 76.7 points.',
        },
        candidates: [
          {
            action: 'fold',
            cost: 0,
            ev: 0,
            derivation:
              'EV(fold) = 0 chips. Folding is the zero point: chips already in the pot are gone either way.',
          },
          {
            action: 'call',
            to: 200,
            cost: 200,
            ev: 705.625,
            derivation:
              'EV(call) = equity x (pot + call) - call = 0.9844 x (720 + 200) - 200 = 705.63 chips.',
            potShareIfCalled: 0.984375,
          },
          {
            action: 'raise',
            to: 400,
            cost: 400,
            ev: 860.3125000000001,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.1953 x 720 + 0.8047 x [ 0.9806 x (720 + 200 + 2 x 200) - 400 ] = 140.63 + 719.69 = 860.31 chips. Risks 400 to win 720. Raising by 200 is the smallest raise allowed: 21.7% of the 920 in the middle once you call. A caller needs 15.2% equity to break even on the extra 200. To stop a raise this size profiting as a bluff, they have to keep playing at least 64.3% of their range.',
            foldEquityAssumed: 0.1953125,
            potShareIfCalled: 0.9805825242718447,
            continuingShare: 0.8046875,
          },
          {
            action: 'raise',
            to: 507,
            cost: 507,
            ev: 926.2812499999999,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.25 x 720 + 0.75 x [ 0.9792 x (720 + 200 + 2 x 307) - 507 ] = 180 + 746.28 = 926.28 chips. Risks 507 to win 720. Raising by 307 is the ⅓-pot size: 33.4% of the 920 in the middle once you call. A caller needs 20% equity to break even on the extra 307. To stop a raise this size profiting as a bluff, they have to keep playing at least 58.7% of their range.',
            foldEquityAssumed: 0.25,
            potShareIfCalled: 0.9791666666666666,
            continuingShare: 0.75,
          },
          {
            action: 'raise',
            to: 660,
            cost: 660,
            ev: 1009.8958333333333,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.3073 x 720 + 0.6927 x [ 0.9774 x (720 + 200 + 2 x 460) - 660 ] = 221.25 + 788.65 = 1,009.9 chips. Risks 660 to win 720. Raising by 460 is the ½-pot size: 50% of the 920 in the middle once you call. A caller needs 25% equity to break even on the extra 460. To stop a raise this size profiting as a bluff, they have to keep playing at least 52.2% of their range.',
            foldEquityAssumed: 0.30729166666666663,
            potShareIfCalled: 0.9774436090225563,
            continuingShare: 0.6927083333333334,
          },
          {
            action: 'raise',
            to: 745,
            cost: 745,
            ev: 1053.3463541666665,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.3307 x 720 + 0.6693 x [ 0.9767 x (720 + 200 + 2 x 545) - 745 ] = 238.12 + 815.22 = 1,053.35 chips. Risks 745 to win 720. Raising by 545 puts your whole remaining stack in. A caller needs 27.1% equity to break even on the extra 545. To stop a raise this size profiting as a bluff, they have to keep playing at least 49.1% of their range.',
            foldEquityAssumed: 0.33072916666666663,
            potShareIfCalled: 0.9766536964980544,
            continuingShare: 0.6692708333333334,
            allIn: true,
          },
        ],
        suggestion: {
          action: 'raise',
          sizeRange: {
            min: 745,
            max: 745,
          },
          confidence: 'reasonable',
          plain: 'Raise to 745. It is worth more than calling, even if you are called.',
          reason:
            'Raising is ahead by 347.7 units over calling. Called only by the strongest 67%, raising to 745 is worth 512.4 units more than calling.',
          whatWouldChangeIt: [
            'This assumes a raise to 745 is called by the strongest 67% of the range on this board, and the rest fold. If every hand called, it would be worth 1,233.6 units instead of 1,053.3.',
            'Being raised is not modelled here, so treat the figure as optimistic.',
          ],
        },
        stackContext: {
          effectiveStack: 745,
          spr: 1.0347222222222223,
          potOddsOfferedByPotSizedBet: 0.3333333333333333,
          explanation:
            'Chips already bet this street are still in play. The deepest opponent has 545 behind and 200 more than you in front of them, so 745 can still come against you. Yours is the shorter stack: you have 745 and the deepest opponent has 745, so at most 745 can change hands. SPR = effective stack / pot = 745 / 720 = 1.03. There are 1.03 pots behind, which is the "low" band. One or two called bets put the stacks in, each pot-sized or an all-in for less. The question on this street is whether you are committing. SPR shapes the decision but does not settle it: your hand, their range and position still matter.',
        },
        assumptions: [
          'Your share assumes no more betting before the showdown.',
          'You hold exactly 9h8h.',
          'Quartile holds one of 384 two-card combinations from the strongest 40%, each equally likely.',
          'Bet and raise figures assume only the strongest hands on this board call, and more fold to bigger bets. That is a guess, not a measurement.',
          'Folding counts as zero: units already in the pot are gone either way.',
          'The review assumes what the live Coach assumed: each opponent holds one of the strongest 40% of starting hands. That is a guess, not a read of their cards.',
        ],
        uncertainty: {
          method: 'exact-enumeration',
          summary: 'An exact count over the opponent range: 384 showdowns.',
          confidenceInterval: null,
          limitations: ['How opponents really play: every hand they could hold counts the same.'],
        },
        teachingNotes: [
          'The pot is laying you 3.6 to 1, so you need 21.7% to break even on a call. That number depends only on the price, not on your cards.',
          'At an SPR of 1.0 the stacks are shallow enough that a called pot-sized bet leaves less behind than the pot will then hold. So the decision to commit is effectively made now.',
          'The ½-pot raise to 660 risks 660 to win 720. It is already break-even or better when called, so it does not need to win uncontested at all.',
        ],
      },
    },
    {
      sequence: 10,
      street: 'river',
      seat: 2,
      action: 'call',
      to: 507,
      amountPaid: 307,
      potBefore: 1227,
      wasAutomatic: false,
      automaticReason: null,
      analysis: null,
    },
  ],
};

/** Hand 0041: folded out preflop. Empty reveal, and that is the correct result. */
export const REVIEW_HAND_FOLDED: HandReviewResponse = {
  hand: {
    id: 'hand-0041',
    roomId: 'room-lab-01',
    handNumber: 41,
    startedAt: '2026-08-17T18:40:52.000Z',
    completedAt: '2026-08-17T18:41:09.000Z',
    board: [],
    heroNet: 30,
    endedByFold: true,
    potTotal: 90,
  },
  commitmentRoot: '3abc00d9db40420086ed9326bbb6036382e1b04bc6ee65442444e55752a7c76f',
  commitmentContext: 'room-lab-01:41:hand-0041',
  buttonSeat: 0,
  forcedBets: [
    {
      seat: 0,
      amount: 0,
    },
    {
      seat: 1,
      amount: 10,
    },
    {
      seat: 2,
      amount: 20,
    },
  ],
  reveal: {
    commitment: {
      algorithm: 'sha256',
      version: 'prl-deck-v2',
      root: '3abc00d9db40420086ed9326bbb6036382e1b04bc6ee65442444e55752a7c76f',
      context: 'room-lab-01:41:hand-0041',
    },
    cards: [],
    complete: false,
  },
  verification: {
    ok: true,
    verifiedPositions: 0,
    reason:
      'nothing became public in this hand — no board was dealt and nobody showed — so there is nothing to prove, and an empty reveal is the correct result',
  },
  seats: [
    {
      seat: 0,
      displayName: 'You',
      isBot: false,
      startingStack: 1000,
      net: 30,
      holeCards: ['9h', '8h'],
      showedDown: false,
    },
    {
      seat: 1,
      displayName: 'Ledger',
      isBot: true,
      startingStack: 1000,
      net: -10,
      holeCards: null,
      showedDown: false,
    },
    {
      seat: 2,
      displayName: 'Quartile',
      isBot: true,
      startingStack: 1000,
      net: -20,
      holeCards: null,
      showedDown: false,
    },
  ],
  showdownWinners: [],
  decisions: [
    {
      sequence: 1,
      street: 'preflop',
      seat: 0,
      action: 'raise',
      to: 60,
      amountPaid: 60,
      potBefore: 30,
      wasAutomatic: false,
      automaticReason: null,
      analysis: {
        street: 'preflop',
        potTotal: 30,
        toCall: 20,
        outs: null,
        equity: {
          heroEquity: 0.29949999999999993,
          method: 'monte-carlo',
          trials: 2000,
          confidenceHalfWidthPoints: 1.9971504457480103,
          ruleOfThumb: null,
          perPlayer: [
            {
              label: 'you',
              equity: 0.29949999999999993,
              win: 0.2955,
              tie: 0.0095,
            },
            {
              label: 'Ledger',
              equity: 0.342,
              win: 0.3275,
              tie: 0.0305,
            },
            {
              label: 'Quartile',
              equity: 0.3585,
              win: 0.345,
              tie: 0.0285,
            },
          ],
        },
        potOdds: {
          pot: 30,
          toCall: 20,
          breakEvenEquity: 0.4,
          oddsRatio: 1.5,
          equitySurplus: -0.10050000000000009,
          summary:
            'Calling costs 20 to win the 30 in the pot. You break even with an average share of 40.0% of the pot after your call. The starting guide does not set your share against this price, because the share assumes every opponent stays in with a top 40% hand.',
          explanation:
            'Calling costs 20 to win the 30 in the middle, which does not count your own call. You break even at 20 / (30 + 20) = 40.0% equity. 1 player after you has yet to match the bet. Your equity assumes they stay to the showdown, but this price leaves out their chips. If they call too, you play for 60 and need 33.3%. A raise behind you is not modelled, and it can cost the whole call. The starting guide does not set your share against this price, because the share assumes every opponent stays in with a top 40% hand.',
        },
        candidates: [
          {
            action: 'fold',
            cost: 0,
            ev: 0,
            derivation:
              'EV(fold) = 0 chips. Folding is the zero point: chips already in the pot are gone either way.',
          },
          {
            action: 'call',
            to: 20,
            cost: 20,
            ev: -5.025000000000004,
            derivation: 'EV(call) = equity x (pot + call) - call = 0.2995 x (30 + 20) - 20 = -5.03 chips.',
            potShareIfCalled: 0.29949999999999993,
          },
          {
            action: 'raise',
            to: 40,
            cost: 40,
            ev: 2.020749999999996,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.35 x 30 + 0.65 x [ 0.2995 x (30 + 20 + 2 x 20) - 40 ] = 10.5 + (-8.48) = 2.02 chips. Risks 40 to win 30. Raising by 20 is the smallest raise allowed: 40% of the 50 in the middle once you call. A caller needs 22.2% equity to break even on the extra 20. To stop a raise this size profiting as a bluff, they have to keep playing at least 42.9% of their range.',
            foldEquityAssumed: 0.35,
            potShareIfCalled: 0.29949999999999993,
          },
          {
            action: 'raise',
            to: 45,
            cost: 45,
            ev: 0.717499999999994,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.35 x 30 + 0.65 x [ 0.2995 x (30 + 20 + 2 x 25) - 45 ] = 10.5 + (-9.78) = 0.72 chips. Risks 45 to win 30. Raising by 25 is the ½-pot size: 50% of the 50 in the middle once you call. A caller needs 25% equity to break even on the extra 25. To stop a raise this size profiting as a bluff, they have to keep playing at least 40% of their range.',
            foldEquityAssumed: 0.35,
            potShareIfCalled: 0.29949999999999993,
          },
          {
            action: 'raise',
            to: 53,
            cost: 53,
            ev: -1.3677000000000064,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.35 x 30 + 0.65 x [ 0.2995 x (30 + 20 + 2 x 33) - 53 ] = 10.5 + (-11.87) = -1.37 chips. Risks 53 to win 30. Raising by 33 is the ⅔-pot size: 66% of the 50 in the middle once you call. A caller needs 28.4% equity to break even on the extra 33. To stop a raise this size profiting as a bluff, they have to keep playing at least 36.1% of their range.',
            foldEquityAssumed: 0.35,
            potShareIfCalled: 0.29949999999999993,
          },
          {
            action: 'raise',
            to: 70,
            cost: 70,
            ev: -5.798750000000005,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.35 x 30 + 0.65 x [ 0.2995 x (30 + 20 + 2 x 50) - 70 ] = 10.5 + (-16.3) = -5.8 chips. Risks 70 to win 30. Raising by 50 is the pot-sized size: 100% of the 50 in the middle once you call. A caller needs 33.3% equity to break even on the extra 50. To stop a raise this size profiting as a bluff, they have to keep playing at least 30% of their range.',
            foldEquityAssumed: 0.35,
            potShareIfCalled: 0.29949999999999993,
          },
          {
            action: 'raise',
            to: 1000,
            cost: 1000,
            ev: -248.20325000000008,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.35 x 30 + 0.65 x [ 0.2995 x (30 + 20 + 2 x 980) - 1,000 ] = 10.5 + (-258.7) = -248.2 chips. Risks 1,000 to win 30. Raising by 980 puts your whole remaining stack in. A caller needs 48.8% equity to break even on the extra 980. To stop a raise this size profiting as a bluff, they have to keep playing at least 2.9% of their range.',
            foldEquityAssumed: 0.35,
            potShareIfCalled: 0.29949999999999993,
            allIn: true,
          },
        ],
        suggestion: {
          action: 'fold',
          confidence: 'low',
          basis: 'starting-guide',
          plain:
            'Starting guide: fold. Your hand is in the top 49% of starting hands. With 2 other players still in, the guide plays the top 29%.',
          reason:
            'This is a rule of thumb, not a calculation. It plays a hand that is more likely than not the strongest among the players still in.',
          whatWouldChangeIt: [
            'Fewer players still in means the guide plays more hands.',
            'The ranking is all-in strength against a random hand. It undervalues small pairs and suited connected cards.',
            'If the break-even share were 15% or less, the price would decide and not the guide.',
            'The guide does not know how these players play.',
          ],
        },
        stackContext: {
          effectiveStack: 1000,
          spr: 33.333333333333336,
          potOddsOfferedByPotSizedBet: 0.3333333333333333,
          explanation:
            'Chips already bet this street are still in play. The deepest opponent has 990 behind and 10 more than you in front of them, so 1,000 can still come against you. Yours is the shorter stack: you have 1,000 and the deepest opponent has 1,000, so at most 1,000 can change hands with any one opponent. Each of the 2 opponents has its own effective stack, the smaller of yours and theirs. 1,000 is the largest of them, and the most you can lose. SPR = effective stack / pot = 1,000 / 30 = 33.33. There are 33.33 pots behind, which is the "very-high" band. Almost all of the money is still behind. A later mistake can cost far more than what is in the pot now. SPR shapes the decision but does not settle it: your hand, their range and position still matter.',
        },
        assumptions: [
          'The starting guide assumes each of the 2 other players holds any two cards.',
          'The rest of this list is for your share and the units figures.',
          'Your share assumes no more betting before the showdown.',
          'You hold exactly 9h8h.',
          'Ledger and Quartile each hold one of 500 two-card combinations from the strongest 40%, each equally likely.',
          'Bet and raise figures assume everyone else folds to them 35% of the time. That is a guess, not a measurement. You can change it in the Scenario Lab.',
          'Folding counts as zero: units already in the pot are gone either way.',
          'The review assumes what the live Coach assumed: each opponent holds one of the strongest 40% of starting hands. That is a guess, not a read of their cards.',
        ],
        uncertainty: {
          method: 'monte-carlo',
          summary: 'An estimate from 2,000 random deals.',
          confidenceInterval: {
            level: 0.95,
            halfWidthPoints: 1.9971504457480103,
          },
          limitations: [
            'Betting on later rounds, and what you could win or lose there.',
            'How opponents really play: every hand they could hold counts the same.',
            'A raise from the player yet to match the bet, which could cost the whole call.',
            'Folds before the showdown: your share assumes every opponent stays.',
          ],
        },
        teachingNotes: [
          'The pot is laying you 1.5 to 1, so you need 40.0% to break even on a call. That number depends only on the price, not on your cards.',
          'At an SPR of 33.3 there is a lot of money left behind. Hands that can keep improving are worth more than they look now.',
          'The ½-pot raise to 45 risks 45 to win 30. To break even it would need to win uncontested 33% of the time, counting your 29.9% equity when called. With no equity when called, it would need 45 / (30 + 45) = 60%.',
        ],
      },
    },
    {
      sequence: 2,
      street: 'preflop',
      seat: 1,
      action: 'fold',
      to: null,
      amountPaid: 0,
      potBefore: 90,
      wasAutomatic: false,
      automaticReason: null,
      analysis: null,
    },
    {
      sequence: 3,
      street: 'preflop',
      seat: 2,
      action: 'fold',
      to: null,
      amountPaid: 0,
      potBefore: 90,
      wasAutomatic: true,
      automaticReason: 'timeout',
      analysis: null,
    },
  ],
};

/**
 * The index rows, newest first.
 *
 * `heroNet` is nullable and one row uses it: hand 0039 is still unsettled, so there is no net yet.
 * The list must render that as "not settled" rather than as zero — a zero would read as a hand that
 * broke even, which is a different fact. Hand 0043 was interrupted on the flop, shaped as the API sends
 * one, and is newest so the first page paints its chip.
 */
export const REVIEW_HAND_SUMMARIES: readonly HandSummary[] = [
  {
    id: 'hand-0043',
    roomId: 'room-lab-01',
    handNumber: 43,
    startedAt: '2026-08-17T18:44:20.000Z',
    completedAt: '2026-08-17T18:51:02.000Z',
    board: ['Ac', '7h', '2d'],
    heroNet: 0,
    endedByFold: false,
    interrupted: true,
    potTotal: 120,
  },
  REVIEW_HAND_SHOWDOWN.hand,
  REVIEW_HAND_FOLDED.hand,
  {
    id: 'hand-0040',
    roomId: 'room-lab-01',
    handNumber: 40,
    startedAt: '2026-08-17T18:38:04.000Z',
    completedAt: '2026-08-17T18:39:31.000Z',
    board: ['Td', '9d', '4s', 'Qc'],
    heroNet: -240,
    endedByFold: true,
    potTotal: 610,
  },
  {
    id: 'hand-0039',
    roomId: 'room-lab-01',
    handNumber: 39,
    startedAt: '2026-08-17T18:36:40.000Z',
    completedAt: null,
    board: ['Ks', '7h', '3h'],
    heroNet: null,
    endedByFold: false,
    potTotal: 180,
  },
  {
    id: 'hand-0038',
    roomId: 'room-lab-01',
    handNumber: 38,
    startedAt: '2026-08-17T18:34:52.000Z',
    completedAt: '2026-08-17T18:35:18.000Z',
    board: [],
    heroNet: -20,
    endedByFold: true,
    potTotal: 50,
  },
  {
    id: 'hand-0037',
    roomId: 'room-lab-01',
    handNumber: 37,
    startedAt: '2026-08-17T18:32:15.000Z',
    completedAt: '2026-08-17T18:33:47.000Z',
    board: ['6c', '6h', '2d', 'Jc', '8s'],
    heroNet: 418,
    endedByFold: false,
    potTotal: 836,
  },
  {
    id: 'hand-0036',
    roomId: 'room-lab-01',
    handNumber: 36,
    startedAt: '2026-08-17T18:30:02.000Z',
    completedAt: '2026-08-17T18:30:44.000Z',
    board: ['Ac', 'Qs', '5d'],
    heroNet: -65,
    endedByFold: true,
    potTotal: 190,
  },
  {
    id: 'hand-0035',
    roomId: 'room-lab-01',
    handNumber: 35,
    startedAt: '2026-08-17T18:28:19.000Z',
    completedAt: '2026-08-17T18:29:55.000Z',
    board: ['9s', '8c', '7d', '2h', 'Ad'],
    heroNet: 0,
    endedByFold: false,
    potTotal: 520,
  },
  {
    id: 'hand-0034',
    roomId: 'room-lab-01',
    handNumber: 34,
    startedAt: '2026-08-17T18:26:33.000Z',
    completedAt: '2026-08-17T18:27:02.000Z',
    board: [],
    heroNet: 30,
    endedByFold: true,
    potTotal: 90,
  },
];

const REVIEWS_BY_ID: ReadonlyMap<string, HandReviewResponse> = new Map([
  [REVIEW_HAND_SHOWDOWN.hand.id, REVIEW_HAND_SHOWDOWN],
  [REVIEW_HAND_FOLDED.hand.id, REVIEW_HAND_FOLDED],
]);

/** The empty state a reader with no hands yet would get. Not an error, and it must not look like one. */
export function emptyHandListFixture(): HandListResponse {
  return { hands: [], nextCursor: null };
}

/** One review, or null for a hand this fixture has no review for. */
export function handReviewFixture(handId: string): HandReviewResponse | null {
  return REVIEWS_BY_ID.get(handId) ?? null;
}

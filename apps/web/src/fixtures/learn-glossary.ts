/**
 * The complete glossary: the A-Z jump list, the topic filter and the "see also" cross-references only
 * behave realistically at full size.
 *
 * Every string here is copied verbatim from `packages/content/data`; a fixture that drifts from the
 * content it stands in for is a screen reviewed against fiction. No computed figure appears in this
 * file: every number a learner reads is computed in the browser from the `liveCalculation` and
 * `calculation` parameters (ADR 0006, `src/lib/learn-calculations.ts`). The only percentages here are
 * inputs, such as a fold probability or an assumed win rate.
 */

import type { GlossaryEntry } from '@prl/contracts';

export const LEARN_GLOSSARY: readonly GlossaryEntry[] = [
  {
    id: 'all-in',
    term: 'All-in',
    short: 'betting all the units you have left',
    definition:
      'Betting all the units you have left. It is a bet, a raise or a call that uses your last units. You can win from each opponent only what you put in.',
    topics: ['rules-and-flow', 'tournaments'],
    seeAlso: ['table-stakes', 'side-pot', 'main-pot', 'push-fold'],
  },
  {
    id: 'alpha',
    term: 'Alpha (break-even bluff frequency)',
    short: 'how often a bet with nothing must work to break even',
    definition:
      'How often a bet with a weak hand must succeed to break even. Divide your bet by the pot plus your bet. A larger bet must succeed more often.',
    formula: 'alpha = bet / (pot + bet)',
    topics: ['fold-equity-and-bluffing', 'pot-odds-and-ev'],
    seeAlso: ['minimum-defence-frequency', 'bluff', 'fold-equity', 'break-even-equity'],
  },
  {
    id: 'ante',
    term: 'Ante',
    short: 'an amount every player must put in before the deal',
    definition:
      'A forced payment from every player before the deal. It goes straight into the pot. Unlike a blind, it never reduces what you must call.',
    topics: ['positions-and-blinds', 'tournaments'],
    seeAlso: ['blinds', 'dead-money', 'm-ratio', 'push-fold'],
  },
  {
    id: 'backdoor-draw',
    term: 'Backdoor draw (runner-runner)',
    short: 'a draw that needs both remaining cards to hit',
    definition:
      'A draw needing the turn and river, like three cards of one suit after the flop. Alone, it is never a reason to continue.',
    topics: ['hand-reading-and-outs', 'probability-and-equity'],
    seeAlso: ['flush-draw', 'outs', 'implied-odds'],
  },
  {
    id: 'bankroll',
    term: 'Bankroll',
    short: 'the total units kept for playing',
    definition:
      'The total units kept for playing. In this lab it is a free, resettable pool of units. It measures how large a swing you can absorb.',
    topics: ['variance-and-bankroll'],
    seeAlso: ['risk-of-ruin', 'standard-deviation', 'units', 'downswing'],
  },
  {
    id: 'bet',
    term: 'Bet',
    short: 'the first units put in on a street',
    definition: 'The first units put in on a street. A later increase is a raise. Matching it is a call.',
    topics: ['rules-and-flow', 'bet-sizing-and-spr'],
    seeAlso: ['raise', 'check', 'value-bet', 'bluff'],
  },
  {
    id: 'big-blind',
    term: 'Big blind',
    short: 'the larger forced bet posted before the deal',
    definition:
      'The larger forced bet posted before the deal. The player two seats left of the button posts it, or one seat left heads-up. It is also the smallest opening bet, and the usual unit for stack size.',
    topics: ['positions-and-blinds', 'rules-and-flow'],
    seeAlso: ['small-blind', 'big-blind-option', 'blinds'],
  },
  {
    id: 'big-blind-option',
    term: "The option (big blind's)",
    short: "the big blind's chance to act last before the flop",
    definition:
      "The big blind's chance to act last before the flop. If nobody has raised, that player may raise or check. Once someone raises, the option is gone.",
    topics: ['positions-and-blinds', 'rules-and-flow'],
    seeAlso: ['blinds', 'check', 'raise', 'heads-up', 'big-blind', 'limp'],
    aliases: ['option'],
  },
  {
    id: 'blind-defence',
    term: 'Blind defence',
    short: 'continuing from the blinds against a player who raised first',
    definition:
      'Continuing from the blinds against a player who raised first. You already posted part of a bet, so the call is cheaper. You still act first on later streets.',
    topics: ['positions-and-blinds', 'pot-odds-and-ev'],
    seeAlso: ['big-blind', 'position', 'pot-odds'],
  },
  {
    id: 'blinds',
    term: 'Blinds',
    short: 'two forced bets posted before the cards are dealt',
    definition:
      'Two forced bets posted before the cards are dealt. The small blind and the larger big blind post them. They count toward the bet you must match.',
    topics: ['positions-and-blinds', 'rules-and-flow'],
    seeAlso: ['big-blind-option', 'ante', 'dead-money', 'button', 'orbit'],
  },
  {
    id: 'blocker',
    term: 'Blocker',
    short: 'a card you hold that your opponent therefore cannot',
    definition:
      'A card you hold that your opponent therefore cannot. If you hold the ace of spades, they cannot hold it. That removes some of the hands you were worried about.',
    topics: ['ranges', 'fold-equity-and-bluffing'],
    seeAlso: ['combos', 'clean-out', 'nuts', 'range'],
  },
  {
    id: 'bluff',
    term: 'Bluff',
    short: 'a bet with a weak hand, made so opponents fold',
    definition:
      'A bet with a weak hand, made so opponents fold. Its worth is fold equity: you win only if they fold. The price is what you risk against what you can win.',
    topics: ['fold-equity-and-bluffing'],
    seeAlso: ['semi-bluff', 'fold-equity', 'alpha', 'polarised-range'],
  },
  {
    id: 'board',
    term: 'Board',
    short: 'the shared cards dealt face up in the middle',
    definition:
      'The shared cards dealt face up in the middle. There are three on the flop, then one on the turn and one on the river. Everyone uses them with their own two cards.',
    topics: ['rules-and-flow', 'hand-reading-and-outs'],
    seeAlso: ['board-texture', 'hand-ranking'],
  },
  {
    id: 'board-texture',
    term: 'Board texture',
    short: 'how the shared cards connect: suits, pairs, runs, high or low',
    definition:
      'How the shared cards connect: suits, pairs, runs, high or low. Three different suits with no pair and no run connect least. Connected boards help more hands.',
    topics: ['ranges', 'hand-reading-and-outs', 'bet-sizing-and-spr'],
    seeAlso: ['range', 'nuts', 'polarised-range', 'continuation-bet'],
  },
  {
    id: 'break-even-equity',
    term: 'Break-even equity',
    short: 'how often you must win for a call to break even',
    definition:
      'How often you must win for a call to break even. It is the call divided by the pot after you call. Compare that share with how often your hand wins.',
    formula: 'break-even equity = call / (pot including the bet + call)',
    topics: ['pot-odds-and-ev', 'probability-and-equity'],
    seeAlso: ['pot-odds', 'equity', 'expected-value', 'alpha'],
  },
  {
    id: 'button',
    term: 'The button',
    short: "the dealer's seat, which acts last after the flop",
    definition:
      "The dealer's seat, which acts last after the flop. It is marked D and moves one seat left after each hand. Acting last, you see others act first.",
    topics: ['positions-and-blinds'],
    seeAlso: ['position', 'blinds', 'heads-up', 'cutoff'],
  },
  {
    id: 'call',
    term: 'Call',
    short: 'matching the current bet to stay in the hand',
    definition:
      'Matching the current bet to stay in the hand. You put in the difference you still owe. You can also fold or raise.',
    topics: ['rules-and-flow', 'pot-odds-and-ev'],
    seeAlso: ['pot-odds', 'break-even-equity', 'bet'],
  },
  {
    id: 'calling-station',
    term: 'Calling station',
    short: 'a player who calls most bets and rarely raises',
    definition:
      'A player who calls most bets and rarely raises. This player often calls with a weak hand, so a bluff works less often. Bet your good hands instead.',
    topics: ['fold-equity-and-bluffing'],
    seeAlso: ['call', 'bluff', 'value-bet', 'fold-equity'],
  },
  {
    id: 'capped-range',
    term: 'Capped range',
    short: 'hands that can no longer include the strongest ones',
    definition:
      'A group of hands that can no longer include the strongest ones. A player who would have bet a very strong hand, and checked, often lacks one. You can bet more against that group.',
    topics: ['ranges', 'fold-equity-and-bluffing'],
    seeAlso: ['polarised-range', 'range', 'nuts', 'minimum-defence-frequency'],
  },
  {
    id: 'check',
    term: 'Check',
    short: 'passing the action on without betting, when nothing is owed',
    definition:
      'Passing without a bet, when nothing is owed. It costs nothing and the next player acts. Checking is available whenever nothing is owed, which includes the big blind preflop in an unraised pot.',
    topics: ['rules-and-flow'],
    seeAlso: ['bet', 'call', 'continuation-bet'],
  },
  {
    id: 'check-raise',
    term: 'Check-raise',
    short: 'checking, then raising after an opponent bets',
    definition:
      'Checking, then raising after an opponent bets. You let them put units in, then raise. It pays when you expect them to bet.',
    topics: ['rules-and-flow', 'fold-equity-and-bluffing'],
    seeAlso: ['check', 'raise', 'position', 'semi-bluff'],
  },
  {
    id: 'clean-out',
    term: 'Clean out',
    short: 'a card after which you lose at most 1 time in 10',
    definition:
      "A card after which your share of the pot, a split counting half, is at or above 90% against the assumed hand. The 90% line is this lab's. Only these make a price comparison safe.",
    topics: ['hand-reading-and-outs'],
    seeAlso: ['outs', 'dirty-out', 'blocker', 'nuts'],
  },
  {
    id: 'combo-draw',
    term: 'Combo draw',
    short: 'a hand drawing to two better hands at once',
    definition:
      'A hand drawing to two better hands at once. A flush draw plus a straight draw is the usual case. Some cards complete both draws, so count them once.',
    topics: ['hand-reading-and-outs', 'probability-and-equity'],
    seeAlso: ['outs', 'open-ended-straight-draw', 'semi-bluff'],
  },
  {
    id: 'combos',
    term: 'Combos (combinatorics)',
    short: 'the exact two-card holdings inside a type of hand',
    definition:
      'The exact two-card holdings inside a type of hand. Any two different ranks come 12 ways offsuit and 4 suited, and a pair comes 6 ways. A card you have already seen removes the holdings that use it.',
    formula:
      'two-card combinations in a full deck = C(52,2) = 1326; per class: pair 6, suited 4, offsuit 12; a known card removes the combos containing it',
    topics: ['ranges', 'probability-and-equity'],
    seeAlso: ['range', 'blocker', 'capped-range', 'equity'],
  },
  {
    id: 'continuation-bet',
    term: 'Continuation bet (c-bet)',
    short: 'a flop bet by the player who raised before the flop',
    definition:
      'A flop bet by the player who raised before the flop. You are betting again because you showed strength already. It can be a strong hand or a weak one.',
    topics: ['fold-equity-and-bluffing', 'bet-sizing-and-spr'],
    seeAlso: ['fold-equity', 'bluff', 'board-texture', 'range'],
  },
  {
    id: 'counterfeit',
    term: 'Counterfeit',
    short: 'a later board card makes one of your cards useless',
    definition:
      'A later board card makes one of your cards stop counting. Usually the board pairs above your lower pair. That pair no longer plays, and a kicker decides.',
    topics: ['hand-reading-and-outs'],
    seeAlso: ['kicker', 'split-pot', 'playing-the-board', 'reverse-implied-odds'],
  },
  {
    id: 'cutoff',
    term: 'Cutoff',
    short: 'the seat just to the right of the button',
    definition:
      'The seat just to the right of the button. On the flop, turn and river it acts last whenever the button folds. Before the flop the blinds still act after it.',
    topics: ['positions-and-blinds'],
    seeAlso: ['button', 'position', 'open', 'under-the-gun'],
  },
  {
    id: 'dead-money',
    term: 'Dead money',
    short: "units in the pot that belong to nobody's current bet",
    definition:
      'Units in the pot that no current bet owns: antes, folded blinds and earlier bets. They raise the reward for winning the hand.',
    topics: ['pot-odds-and-ev', 'fold-equity-and-bluffing'],
    seeAlso: ['fold-equity', 'pot', 'ante', 'alpha'],
  },
  {
    id: 'dirty-out',
    term: 'Dirty out',
    short: 'a card that puts you ahead but can still lose',
    definition:
      "A card that puts you ahead but beatable: above 50% and below the 90% a clean out needs. The 90% line is this lab's, not poker's. Below 50% it is not an out.",
    formula: 'total outs = clean outs + dirty outs',
    topics: ['hand-reading-and-outs', 'probability-and-equity'],
    seeAlso: ['outs', 'clean-out', 'dominated-hand', 'reverse-implied-odds', 'redraw', 'combo-draw'],
    aliases: ['dirty-outs'],
  },
  {
    id: 'dominated-hand',
    term: 'Dominated hand',
    short: 'a hand that shares a card rank with a stronger one',
    definition:
      'A hand that shares a card rank with a stronger one. A-9 is dominated by A-K: pairing the ace improves both and leaves you behind. What matters is who wins when you both connect.',
    topics: ['ranges', 'hand-reading-and-outs', 'probability-and-equity'],
    seeAlso: ['kicker', 'dirty-out', 'reverse-implied-odds', 'range', 'top-pair'],
    aliases: ['domination'],
  },
  {
    id: 'downswing',
    term: 'Downswing',
    short: 'a long stretch of losing results',
    definition:
      'A long stretch of losing results. It happens even when your decisions are sound. A short run proves nothing, and nothing is ever due.',
    topics: ['variance-and-bankroll', 'risk-psychology'],
    seeAlso: ['variance', 'risk-of-ruin', 'tilt', 'sample-size'],
  },
  {
    id: 'drawing-dead',
    term: 'Drawing dead',
    short: 'having no card left that can win the hand',
    definition:
      'Having no card left that can win the hand. Every remaining card still loses. Calling to improve cannot change the result.',
    topics: ['hand-reading-and-outs'],
    seeAlso: ['outs', 'dirty-out', 'nuts', 'blocker'],
  },
  {
    id: 'effective-stack',
    term: 'Effective stack',
    short: 'the smaller of two stacks: the most that can change hands',
    definition:
      "The smaller of two stacks: the most that can change hands. The bigger stack's extra units never enter the pot. Compare bets with that smaller stack.",
    formula: 'effective stack (against one opponent) = min(your stack, their stack)',
    topics: ['bet-sizing-and-spr', 'rules-and-flow'],
    seeAlso: ['spr', 'table-stakes', 'all-in', 'units'],
  },
  {
    id: 'equity',
    term: 'Equity',
    short: 'how often your hand wins if all the cards are dealt',
    definition:
      'How often your hand wins if all the cards are dealt. Ties count as your share of the pot. The number changes when you assume a different opposing hand.',
    topics: ['probability-and-equity'],
    seeAlso: ['range', 'equity-realisation', 'outs', 'break-even-equity'],
  },
  {
    id: 'equity-realisation',
    term: 'Equity realisation',
    short: 'how much of your winning chance you actually collect',
    definition:
      'How much of your winning chance you actually collect. Betting and position change how much of it you see. A hand that acts last usually collects more.',
    topics: ['probability-and-equity', 'positions-and-blinds'],
    seeAlso: ['equity', 'position', 'spr', 'showdown-value'],
  },
  {
    id: 'expected-value',
    term: 'Expected value (EV)',
    short: 'the average result of a decision repeated many times',
    definition:
      'The average result of a decision repeated many times. A sound decision can lose once and still win on average. Add each result times how often it happens.',
    formula: 'EV = sum over outcomes of (probability of the outcome x units won or lost in that outcome)',
    topics: ['pot-odds-and-ev', 'risk-psychology'],
    seeAlso: ['variance', 'break-even-equity', 'sample-size', 'fold-equity'],
  },
  {
    id: 'flop',
    term: 'Flop',
    short: 'the first three shared cards, dealt together',
    definition:
      'The first three shared cards, dealt together. They come after the first betting round. You then know five of the seven cards you will choose from.',
    topics: ['rules-and-flow'],
    seeAlso: ['preflop', 'turn', 'board', 'street'],
  },
  {
    id: 'flush-draw',
    term: 'Flush draw',
    short: 'four cards of one suit, needing one more',
    definition:
      'Four cards of one suit, needing one more. Any of the nine others in that suit makes it. A bigger flush can beat yours.',
    topics: ['hand-reading-and-outs'],
    seeAlso: ['outs', 'backdoor-draw', 'blocker', 'nuts'],
  },
  {
    id: 'fold',
    term: 'Fold',
    short: 'giving up the hand and what you have put in',
    definition:
      'Giving up the hand and what you have put in. You cannot win the pot after you fold. You also put in nothing more.',
    topics: ['rules-and-flow', 'risk-psychology'],
    seeAlso: ['minimum-defence-frequency', 'fold-equity', 'tilt'],
  },
  {
    id: 'fold-equity',
    term: 'Fold equity',
    short: 'what a bet gains because opponents may fold',
    definition:
      'What a bet gains because your opponent may fold. You then win the pot without a showdown. The estimate is only as good as your guess of how often they fold.',
    formula:
      'EV(bet) = f x pot + (1 - f) x [e x (pot + bet) - (1 - e) x bet], where f = probability they fold, e = your equity when called, assuming no further betting',
    topics: ['fold-equity-and-bluffing', 'pot-odds-and-ev'],
    seeAlso: ['semi-bluff', 'bluff', 'alpha', 'dead-money'],
  },
  {
    id: 'gutshot',
    term: 'Gutshot (inside straight draw)',
    short: 'a straight draw missing one middle card',
    definition:
      'A straight draw missing one middle card. It has roughly half the outs of an open-ended draw. Four cards of one rank complete it, against eight for the open end.',
    topics: ['hand-reading-and-outs'],
    seeAlso: ['open-ended-straight-draw', 'outs', 'semi-bluff'],
  },
  {
    id: 'hand-ranking',
    term: 'Hand ranking',
    short: 'the fixed order of hands, strongest to weakest',
    definition:
      'The fixed order of five-card hands, strongest to weakest. It runs: straight flush, four of a kind, full house, flush, straight, three of a kind, two pair, one pair, high card. Inside one category, ranks decide, and a kicker breaks a tie.',
    topics: ['hand-reading-and-outs', 'rules-and-flow'],
    seeAlso: ['kicker', 'nuts', 'playing-the-board', 'split-pot', 'straight', 'board'],
    aliases: ['hand-rankings'],
  },
  {
    id: 'heads-up',
    term: 'Heads-up',
    short: 'a hand or game with exactly two players',
    definition:
      'A hand or a game with exactly two players. The button posts the small blind and acts first before the flop. After the flop the button acts last.',
    topics: ['positions-and-blinds', 'tournaments'],
    seeAlso: ['button', 'blinds', 'big-blind-option', 'push-fold'],
  },
  {
    id: 'hole-cards',
    term: 'Hole cards',
    short: 'your two private cards, dealt face down',
    definition:
      'Your two private cards, dealt face down. Only you see them. Your best five cards use both, one or neither of them.',
    topics: ['rules-and-flow'],
    seeAlso: ['board', 'playing-the-board', 'hand-ranking'],
  },
  {
    id: 'icm',
    term: 'ICM (independent chip model)',
    short: 'a model that turns tournament chips into a prize share',
    definition:
      'A model that turns tournament chips into a prize share; doubling your stack does not double it. In this lab the prizes are notional unit counts with no value of any kind. It ignores skill, position and blinds.',
    formula:
      'chip-chance model: P(finish first) = your chips / all chips in play, with later places obtained by conditioning on each earlier finisher in turn',
    topics: ['tournaments'],
    seeAlso: ['m-ratio', 'push-fold', 'expected-value', 'all-in'],
  },
  {
    id: 'implied-odds',
    term: 'Implied odds',
    short: 'extra units you expect to win later if you hit',
    definition:
      'Extra units you expect to win later if you hit. They can justify a call the price alone does not. They are a guess about how much your opponent will pay.',
    formula:
      'effective price = call / (pot including the bet + call + units you expect to win later when you hit)',
    topics: ['pot-odds-and-ev', 'bet-sizing-and-spr'],
    seeAlso: ['pot-odds', 'reverse-implied-odds', 'spr', 'outs'],
  },
  {
    id: 'kicker',
    term: 'Kicker',
    short: 'a spare card that breaks a tie between equal hands',
    definition:
      'A spare card that breaks a tie between equal hands. If you both pair the same board card, the other card decides. The higher spare card wins.',
    topics: ['hand-reading-and-outs'],
    seeAlso: ['hand-ranking', 'dominated-hand', 'counterfeit', 'split-pot'],
  },
  {
    id: 'limp',
    term: 'Limp',
    short: 'entering the pot before the flop by just calling',
    definition:
      'Entering the pot before the flop by just calling. You match the big blind and do not raise. Players behind you can still raise.',
    topics: ['positions-and-blinds', 'ranges'],
    seeAlso: ['open', 'three-bet', 'call', 'fold-equity'],
  },
  {
    id: 'm-ratio',
    term: 'M-ratio',
    short: 'how many rounds of blinds a tournament stack can pay',
    definition:
      'How many rounds of blinds a tournament stack can pay. Divide the stack by the forced bets in one trip of the button. A smaller result means less time before you must act.',
    formula: 'M = stack / (small blind + big blind + total antes per orbit)',
    topics: ['tournaments', 'bet-sizing-and-spr'],
    seeAlso: ['orbit', 'push-fold', 'ante', 'icm'],
  },
  {
    id: 'main-pot',
    term: 'Main pot',
    short: 'the part of the pot every remaining player can win',
    definition:
      'The part of the pot every remaining player can win. It stops at the shortest all-in. Anything above that goes into a side pot.',
    topics: ['rules-and-flow'],
    seeAlso: ['side-pot', 'all-in', 'table-stakes', 'pot'],
  },
  {
    id: 'min-raise',
    term: 'Minimum raise',
    short: 'the smallest raise the rules allow',
    definition:
      'The smallest raise the rules allow. The increase must match the last full bet or raise, and at least one big blind. Before the flop, the first raise must at least double the big blind.',
    formula:
      'minimum raise-to = current bet level + max(largest complete bet or raise so far this street, one big blind)',
    topics: ['rules-and-flow', 'bet-sizing-and-spr'],
    seeAlso: ['raise', 'all-in', 'three-bet', 'blinds'],
  },
  {
    id: 'minimum-defence-frequency',
    term: 'Minimum defence frequency (MDF)',
    short: 'how often you must continue so weak hands cannot profit by betting',
    definition:
      'How often you must continue against a bet, or bluffs profit automatically. It describes a strategy, not one hand. Against a player who never bluffs, fold more.',
    formula: 'MDF = pot / (pot + bet) = 1 - alpha',
    topics: ['fold-equity-and-bluffing', 'pot-odds-and-ev'],
    seeAlso: ['alpha', 'fold-equity', 'capped-range', 'fold'],
  },
  {
    id: 'nuts',
    term: 'The nuts',
    short: 'the best possible hand on the current board',
    definition:
      'The best possible hand on the current board. No other two cards beat it right now. It can change when the next card arrives.',
    topics: ['hand-reading-and-outs'],
    seeAlso: ['hand-ranking', 'blocker', 'board-texture', 'polarised-range'],
  },
  {
    id: 'offsuit',
    term: 'Offsuit',
    short: 'two hole cards of different suits',
    definition:
      'Two hole cards of different suits. Written with an o, as in AKo: any two different ranks come 12 ways offsuit and 4 suited. Those two cards can never share one flush.',
    topics: ['ranges', 'hand-reading-and-outs'],
    seeAlso: ['suited', 'combos', 'range'],
  },
  {
    id: 'open',
    term: 'Open (open-raise)',
    short: 'the first raise before the flop',
    definition:
      'The first raise before the flop. Nobody has raised yet. Which hands are worth it depends on how many players act after you.',
    topics: ['positions-and-blinds', 'ranges'],
    seeAlso: ['limp', 'three-bet', 'raise', 'position'],
  },
  {
    id: 'open-ended-straight-draw',
    term: 'Open-ended straight draw',
    short: 'four cards in a row, open at both ends',
    definition:
      'Four cards in a row, open at both ends. Either the rank above or the rank below completes it. That is eight cards, four at each end.',
    topics: ['hand-reading-and-outs'],
    seeAlso: ['gutshot', 'outs', 'semi-bluff', 'board-texture'],
  },
  {
    id: 'orbit',
    term: 'Orbit',
    short: 'one full trip of the button round the table',
    definition:
      'One full trip of the button round the table. Each seat posts the blinds once in that trip. Tournament time pressure is counted in these trips.',
    topics: ['positions-and-blinds', 'tournaments'],
    seeAlso: ['blinds', 'button', 'm-ratio'],
  },
  {
    id: 'outs',
    term: 'Outs',
    short: 'the unseen cards that would give you the winning hand',
    definition:
      'The unseen cards that would give you the winning hand. Count them from your seat, including cards others hold. The count means something only against one assumed hand.',
    topics: ['hand-reading-and-outs', 'probability-and-equity'],
    seeAlso: ['clean-out', 'dirty-out', 'rule-of-2-and-4', 'drawing-dead'],
  },
  {
    id: 'overcard',
    term: 'Overcard',
    short: 'a card higher than the cards it is compared with',
    definition:
      'A card higher than the cards it is compared with. An ace in your hand on a king-high board is one. It can pair later and beat a pair of that lower card.',
    topics: ['hand-reading-and-outs', 'ranges'],
    seeAlso: ['kicker', 'board-texture', 'dominated-hand', 'outs'],
  },
  {
    id: 'overpair',
    term: 'Overpair',
    short: 'a pair in your hand above every board card',
    definition:
      'A pair in your hand above every board card. Two queens on a jack, seven and deuce is one. It beats a pair of a board card, and loses to a higher pair, two pair or better.',
    topics: ['hand-reading-and-outs', 'ranges'],
    seeAlso: ['pocket-pair', 'top-pair', 'overcard', 'board-texture'],
  },
  {
    id: 'playing-the-board',
    term: 'Playing the board',
    short: 'your best hand is the five shared cards alone',
    definition:
      'Your two cards add nothing to the board. At best you share the pot. Anyone whose cards beat the board wins it all.',
    topics: ['hand-reading-and-outs'],
    seeAlso: ['hand-ranking', 'split-pot', 'counterfeit', 'board-texture'],
  },
  {
    id: 'pocket-pair',
    term: 'Pocket pair',
    short: 'two hole cards of the same rank',
    definition:
      'Two hole cards of the same rank. There are six ways to hold any one pair. One more of that rank on the board makes a set.',
    topics: ['hand-reading-and-outs', 'ranges'],
    seeAlso: ['set', 'overpair', 'implied-odds'],
  },
  {
    id: 'polarised-range',
    term: 'Polarised range',
    short: 'strong hands and weak hands, with little between them',
    definition:
      'Strong hands mixed with weak hands, and little between them. You bet the hands that want a call and the hands that want a fold. The middle hands often check.',
    topics: ['ranges', 'bet-sizing-and-spr', 'fold-equity-and-bluffing'],
    seeAlso: ['capped-range', 'range', 'bluff', 'value-bet'],
  },
  {
    id: 'position',
    term: 'Position',
    short: 'how many players still act after you',
    definition:
      'How many players still act after you. Later position sees the others act first. That is why the button is the best seat after the flop.',
    topics: ['positions-and-blinds'],
    seeAlso: ['button', 'under-the-gun', 'cutoff', 'equity-realisation'],
  },
  {
    id: 'pot',
    term: 'Pot',
    short: 'all the units bet so far in this hand',
    definition:
      'All the units bet so far in this hand. It includes the blinds and every call and raise. The best remaining hand takes it.',
    topics: ['rules-and-flow', 'pot-odds-and-ev'],
    seeAlso: ['main-pot', 'side-pot', 'pot-odds', 'dead-money'],
  },
  {
    id: 'pot-odds',
    term: 'Pot odds',
    short: 'the price of a call, compared with the pot',
    definition:
      "The price of a call, compared with the pot. Divide what you must put in by the pot after your call. Written as a ratio ('three to one') or as a share of the final pot.",
    formula: 'pot odds = call / (pot including the bet + call)',
    topics: ['pot-odds-and-ev'],
    seeAlso: ['break-even-equity', 'equity', 'implied-odds', 'call'],
  },
  {
    id: 'preflop',
    term: 'Preflop',
    short: 'the first betting round, before any shared card',
    definition:
      'The first betting round, before any shared card. You have only your two private cards. The flop comes after this round ends.',
    topics: ['rules-and-flow', 'positions-and-blinds'],
    seeAlso: ['blinds', 'open', 'limp', 'street'],
  },
  {
    id: 'push-fold',
    term: 'Push/fold',
    short: 'a short-stack plan with two choices: all-in or fold',
    definition:
      'A plan with two choices before the flop: all-in or fold. It fits a stack small against the blinds, where a smaller raise leaves no room later.',
    topics: ['tournaments', 'bet-sizing-and-spr'],
    seeAlso: ['m-ratio', 'icm', 'all-in', 'spr'],
  },
  {
    id: 'raise',
    term: 'Raise',
    short: 'increasing the bet others must match',
    definition:
      'Increasing the bet others must match. Say the total, as in raise to 100, not the extra 60. The extra alone can mean two different totals.',
    topics: ['rules-and-flow', 'bet-sizing-and-spr'],
    seeAlso: ['min-raise', 'three-bet', 'open', 'bet'],
  },
  {
    id: 'range',
    term: 'Range',
    short: 'all the hands a player could hold here',
    definition:
      'All the hands a player could hold here. You rarely know the exact two cards. You weigh the hands that fit the actions so far.',
    topics: ['ranges', 'probability-and-equity'],
    seeAlso: ['combos', 'polarised-range', 'capped-range', 'equity'],
  },
  {
    id: 'redraw',
    term: 'Redraw',
    short: 'the chance a player who is behind improves again later',
    definition:
      'The chance a player who is behind improves again later. You are ahead now, and a later card can pass you. Count that chance before you treat the hand as won.',
    topics: ['hand-reading-and-outs', 'probability-and-equity', 'variance-and-bankroll'],
    seeAlso: ['dirty-out', 'reverse-implied-odds'],
  },
  {
    id: 'reverse-implied-odds',
    term: 'Reverse implied odds',
    short: 'units you expect to lose later with a second-best hand',
    definition:
      'Units you expect to lose on later bets when second best. You hit and pay off better hands. It can make a cheap call wrong.',
    topics: ['pot-odds-and-ev', 'hand-reading-and-outs'],
    seeAlso: ['implied-odds', 'dirty-out', 'dominated-hand', 'counterfeit'],
  },
  {
    id: 'risk-of-ruin',
    term: 'Risk of ruin',
    short: 'the chance of losing your whole bankroll',
    definition:
      'The chance of losing your whole bankroll. A bigger bankroll or edge makes it smaller, and bigger swings make it larger. The formula assumes a steady edge and no adjustment.',
    formula:
      'risk of ruin ~= exp(-2 x win rate x bankroll / standard deviation^2), with win rate, bankroll and standard deviation in consistent units (e.g. bb/100, bb, bb/100)',
    topics: ['variance-and-bankroll', 'risk-psychology'],
    seeAlso: ['bankroll', 'standard-deviation', 'downswing', 'variance'],
  },
  {
    id: 'river',
    term: 'River',
    short: 'the fifth and last shared card',
    definition:
      'The fifth and last shared card. It is dealt on its own, after the turn. No more cards come after it, so a called hand is final.',
    topics: ['rules-and-flow'],
    seeAlso: ['turn', 'showdown', 'showdown-value', 'street'],
  },
  {
    id: 'rule-of-2-and-4',
    term: 'Rule of 2 and 4',
    short: 'multiply your outs by 2 or 4 to estimate hitting',
    definition:
      'A quick way to estimate hitting: multiply your outs by two with one card to come, or by four with two. The two-times form understates a little: each out is worth about 2.17%, more than 2%. The four-times form reads too high from seven outs up, because it counts hitting on both cards twice. The error grows with the out count: at 9 outs it says 36% against a true 35.0%, at 15 outs 60% against 54.1%. It also assumes you see both cards without paying again.',
    formula:
      'chance of hitting (percent) ~= 2 x outs with one card to come; ~= 4 x outs with two cards to come',
    topics: ['probability-and-equity', 'hand-reading-and-outs'],
    seeAlso: ['outs', 'clean-out', 'equity', 'pot-odds'],
  },
  {
    id: 'run-out',
    term: 'Run-out',
    short: 'the board cards still to come',
    definition:
      'The board cards to come, or those that then came. After a flop all-in, the turn and river are the run-out. Your equity is the share of possible run-outs you win, with a split pot counted as your share.',
    topics: ['probability-and-equity', 'rules-and-flow'],
    seeAlso: ['equity', 'all-in', 'board'],
  },
  {
    id: 'sample-size',
    term: 'Sample size',
    short: 'how many hands a result is based on',
    definition:
      'How many hands a result is based on. A few dozen hands can swing either way. You need many more before the average settles.',
    topics: ['variance-and-bankroll', 'risk-psychology'],
    seeAlso: ['variance', 'standard-deviation', 'expected-value', 'downswing'],
  },
  {
    id: 'semi-bluff',
    term: 'Semi-bluff',
    short: 'a bet with a hand that is behind but can improve',
    definition:
      'A bet with a hand that is behind but can improve. You can win if they fold, or if you hit. A flush draw bet is the usual case.',
    topics: ['fold-equity-and-bluffing', 'hand-reading-and-outs'],
    seeAlso: ['bluff', 'fold-equity', 'outs', 'open-ended-straight-draw'],
  },
  {
    id: 'set',
    term: 'Set',
    short: 'three of a kind using a pair in your hand',
    definition:
      'Three of a kind using a pair in your hand. One of that rank is on the board, and the other two are in your hand. It is hidden, because the board shows only one.',
    topics: ['hand-reading-and-outs'],
    seeAlso: ['pocket-pair', 'trips', 'implied-odds'],
  },
  {
    id: 'shove',
    term: 'Shove',
    short: 'going all-in, usually as a raise',
    definition:
      'Going all-in, usually as a raise; also called a push or a jam. You put in every unit you have left.',
    topics: ['fold-equity-and-bluffing', 'tournaments'],
    seeAlso: ['all-in', 'push-fold', 'fold-equity'],
  },
  {
    id: 'showdown',
    term: 'Showdown',
    short: 'comparing hands after the last betting round',
    definition:
      'Comparing hands after the last betting round. The best five-card hand wins the pot. Equal hands share it.',
    topics: ['rules-and-flow', 'hand-reading-and-outs'],
    seeAlso: ['hand-ranking', 'showdown-value', 'split-pot'],
  },
  {
    id: 'showdown-value',
    term: 'Showdown value',
    short: 'a hand too weak to bet but able to win if checked',
    definition:
      'A hand too weak to bet but able to win if checked. You check and win when the other hands are weaker. Betting it mostly gets calls from better hands.',
    topics: ['hand-reading-and-outs', 'pot-odds-and-ev'],
    seeAlso: ['showdown', 'value-bet', 'bluff', 'equity-realisation'],
  },
  {
    id: 'side-pot',
    term: 'Side pot',
    short: 'a separate pot the short all-in player cannot win',
    definition:
      "A separate pot the short all-in player cannot win. It holds the units bet above that player's stack. Only the players who matched that extra can win it.",
    formula:
      'layer amount = sum over contributors of (min(their total commitment, this cap) - min(their total commitment, previous cap))',
    topics: ['rules-and-flow'],
    seeAlso: ['main-pot', 'all-in', 'table-stakes', 'uncalled-bet'],
  },
  {
    id: 'small-blind',
    term: 'Small blind',
    short: 'the smaller forced bet posted before any cards',
    definition:
      'The smaller forced bet posted before the deal. The player immediately left of the button posts it, except heads-up, where the button posts it. It is only part of a full bet, so that player still owes the rest.',
    topics: ['positions-and-blinds', 'rules-and-flow'],
    seeAlso: ['big-blind', 'blinds', 'position'],
  },
  {
    id: 'split-pot',
    term: 'Split pot (chop)',
    short: 'equal hands share the pot between them',
    definition:
      'Equal hands share the pot between them. Each winner gets the same share. The shared cards alone can make this happen.',
    topics: ['rules-and-flow', 'hand-reading-and-outs'],
    seeAlso: ['showdown', 'hand-ranking', 'counterfeit', 'playing-the-board'],
  },
  {
    id: 'spr',
    term: 'SPR (stack-to-pot ratio)',
    short: 'the smaller stack divided by the pot',
    definition:
      'The smaller stack divided by the pot. A low number means one pot-sized bet can commit you. A high number leaves room for more streets of betting.',
    formula: 'SPR = effective stack / pot',
    topics: ['bet-sizing-and-spr'],
    seeAlso: ['effective-stack', 'pot', 'implied-odds', 'all-in'],
  },
  {
    id: 'stack',
    term: 'Stack',
    short: 'the units you have on the table to bet',
    definition:
      'The units you have on the table to bet. You cannot add more during the hand. Bets come out of this pile.',
    topics: ['rules-and-flow', 'bet-sizing-and-spr'],
    seeAlso: ['effective-stack', 'table-stakes', 'all-in', 'spr'],
  },
  {
    id: 'standard-deviation',
    term: 'Standard deviation',
    short: 'a measure of how far results swing from average',
    definition:
      "A measure of how far results swing from the average. It is in the results' units, so you can compare it with your edge. Over n hands it grows with the square root of n; the edge grows with n.",
    formula: 'standard deviation over n hands = (standard deviation per 100 hands) x sqrt(n / 100)',
    topics: ['variance-and-bankroll'],
    seeAlso: ['variance', 'sample-size', 'risk-of-ruin', 'expected-value'],
  },
  {
    id: 'straight',
    term: 'Straight',
    short: 'five cards in a row, not all one suit',
    definition:
      'Five cards in a row, not all one suit. The ace plays at either end. A-2-3-4-5 (the wheel) is a legal straight and is the weakest one; the ace does not wrap around, so K-A-2-3-4 is not a straight.',
    topics: ['rules-and-flow', 'hand-reading-and-outs'],
    seeAlso: ['hand-ranking', 'open-ended-straight-draw', 'gutshot'],
  },
  {
    id: 'street',
    term: 'Street',
    short: 'one stage of a hand with its betting round',
    definition:
      'One stage of a hand with its betting round. The four stages are before the flop, the flop, the turn and the river. Each builds on the pot.',
    topics: ['rules-and-flow'],
    seeAlso: ['showdown', 'board-texture', 'position'],
  },
  {
    id: 'suited',
    term: 'Suited',
    short: 'two hole cards of the same suit',
    definition:
      'Two hole cards of the same suit. Written with an s, as in AKs. They need three more of that suit on the board, so the extra chance is small.',
    topics: ['ranges', 'hand-reading-and-outs'],
    seeAlso: ['offsuit', 'suited-connectors', 'flush-draw', 'combos'],
  },
  {
    id: 'suited-connectors',
    term: 'Suited connectors',
    short: 'two hole cards of one suit, next in rank',
    definition:
      'Two hole cards of one suit, next in rank. Seven-six of hearts is one. They can make straights and flushes, and both need several cards.',
    topics: ['ranges', 'bet-sizing-and-spr'],
    seeAlso: ['suited', 'implied-odds', 'open-ended-straight-draw', 'effective-stack'],
  },
  {
    id: 'table-stakes',
    term: 'Table stakes',
    short: 'you play only with the units in front of you',
    definition:
      'You play a hand only with the units in front of you. You cannot add more during the hand. Nobody can force you out by betting more than you have, and you cannot win more than you risked.',
    topics: ['rules-and-flow'],
    seeAlso: ['all-in', 'side-pot', 'effective-stack', 'uncalled-bet'],
  },
  {
    id: 'three-bet',
    term: '3-bet',
    short: 'the second raise in a betting round',
    definition:
      'The second raise in a betting round. Before the flop the big blind is the first bet, so the first raise is the 2-bet. The raise over that is the 3-bet, and the next is the 4-bet.',
    topics: ['ranges', 'positions-and-blinds'],
    seeAlso: ['open', 'raise', 'min-raise', 'polarised-range'],
  },
  {
    id: 'tilt',
    term: 'Tilt',
    short: 'playing worse because of how you feel',
    definition:
      'Playing worse because of how you feel. It usually follows a loss, and sometimes a win. Stop the session, because chasing losses is the most expensive habit.',
    topics: ['risk-psychology'],
    seeAlso: ['downswing', 'variance', 'expected-value', 'sample-size'],
  },
  {
    id: 'top-pair',
    term: 'Top pair',
    short: 'a pair made with the highest card on the board',
    definition:
      'A pair made with the highest card on the board. You hold that rank, and the board holds it too. Your other card is the kicker that breaks ties.',
    topics: ['hand-reading-and-outs', 'ranges'],
    seeAlso: ['kicker', 'dominated-hand', 'showdown-value'],
  },
  {
    id: 'trips',
    term: 'Trips',
    short: 'three of a kind using a pair on the board',
    definition:
      'Three of a kind using a pair on the board. You hold the third card, and the pair is public. Anyone else with that rank shares those three, and a kicker can still decide.',
    topics: ['hand-reading-and-outs'],
    seeAlso: ['set', 'kicker', 'hand-ranking'],
  },
  {
    id: 'turn',
    term: 'Turn',
    short: 'the fourth shared card, dealt on its own',
    definition:
      'The fourth shared card, dealt on its own. One card remains, so a draw has one chance to hit. That is why the rule of 2 and 4 uses two here.',
    topics: ['rules-and-flow', 'probability-and-equity'],
    seeAlso: ['flop', 'river', 'rule-of-2-and-4', 'street'],
  },
  {
    id: 'uncalled-bet',
    term: 'Uncalled bet',
    short: 'the part of a bet nobody matched, returned to you',
    definition:
      'The part of a bet nobody matched, returned to you. If you bet 100 and nobody calls, you get 100 back. You do not win your own unmatched bet.',
    topics: ['rules-and-flow'],
    seeAlso: ['side-pot', 'table-stakes', 'all-in'],
  },
  {
    id: 'under-the-gun',
    term: 'Under the gun (UTG)',
    short: 'the first seat to act before the flop',
    definition:
      'The seat just left of the big blind. It acts first before the flop, the hardest seat, since everyone else reacts. After the flop the blinds act before it; the small blind is first of all.',
    topics: ['positions-and-blinds'],
    seeAlso: ['position', 'cutoff', 'button', 'open'],
  },
  {
    id: 'units',
    term: 'Units (chips)',
    short: 'free play counters with no value, used to size bets',
    definition:
      'The counters this lab uses to size bets. They are free, resettable and have no value of any kind. They cannot be bought, transferred, redeemed or cashed out.',
    topics: ['rules-and-flow', 'variance-and-bankroll'],
    seeAlso: ['bankroll', 'pot', 'effective-stack'],
  },
  {
    id: 'value-bet',
    term: 'Value bet',
    short: 'a bet you want worse hands to call',
    definition:
      'A bet you want worse hands to call. You win more when they call than when they fold. If only better hands call, you wanted a check.',
    topics: ['bet-sizing-and-spr', 'pot-odds-and-ev'],
    seeAlso: ['bluff', 'polarised-range', 'showdown-value', 'range'],
  },
  {
    id: 'variance',
    term: 'Variance',
    short: 'how far results swing around their average',
    definition:
      'How far results swing around their average. A real run of hands can sit far from what you expect. A wide swing does not mean the edge is gone.',
    formula:
      'variance = (standard deviation)^2; over n hands, variance scales with n while expectation also scales with n',
    topics: ['variance-and-bankroll', 'risk-psychology'],
    seeAlso: ['standard-deviation', 'sample-size', 'downswing', 'expected-value'],
  },
];

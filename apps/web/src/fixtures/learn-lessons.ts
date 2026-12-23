/**
 * The lessons with a body, chosen so that between them they exercise every `LessonBlock` variant and
 * every `LiveCalculation` kind in the contract, plus `tournament-chips-and-icm`, whose title has the
 * longest word, so `test:layout` measures the finish button at its widest. The rest appear only in the index.
 * Copied verbatim from `packages/content/data`, with no computed figure: see `learn-glossary.ts`.
 */

import type { Lesson } from '@prl/contracts';

export const LEARN_LESSONS: readonly Lesson[] = [
  {
    id: 'hand-flow',
    title: "How a hand of Hold'em runs",
    summary:
      'Follow one hand from start to finish: what is dealt, who acts when, and the four rounds of betting.',
    topic: 'rules-and-flow',
    difficulty: 'intro',
    readingOrder: 1,
    estimatedMinutes: 4,
    prerequisites: [],
    blocks: [
      {
        kind: 'prose',
        text: "Every hand of No-Limit Hold'em runs in the same order.",
      },
      {
        kind: 'prose',
        text: "The button marks the dealer's seat and moves one seat to the left after every hand. Bets are made in units, also called chips: free play counters with no value.",
      },
      {
        kind: 'heading',
        text: 'The order of a hand',
      },
      {
        kind: 'list',
        ordered: true,
        items: [
          'Post. Before the deal, the two players left of the button put in forced bets called blinds: the small blind, then the larger big blind. With only two players this works differently, and the blinds lesson covers that separately.',
          'Deal. Each player gets two private cards, face down. Only you see yours.',
          'Preflop betting. This is the first round, before any shared card. The player left of the big blind acts first, and play goes to the left.',
          'Flop. Three shared cards, called community cards, are dealt face up. The next round starts with the first player still in left of the button.',
          'Turn. A fourth shared card, and a third betting round in the same order.',
          'River. A fifth and last shared card, and the last betting round.',
          'Showdown. If two or more players are left, the best five-card hand wins the pot: all the units bet so far.',
        ],
      },
      {
        kind: 'callout',
        tone: 'insight',
        title: 'Two private cards, five shared cards',
        text: 'Your hand is the best five of your two cards and the five shared ones. Each stage with its betting round is a street.',
      },
      {
        kind: 'heading',
        text: 'What ends a betting round',
      },
      {
        kind: 'list',
        items: [
          'Everyone able to act has had a turn and matched the largest bet, or nobody bet. Nobody waits for a player who has no units left.',
          'Everyone else folded, giving up the hand. The last player wins at once and need not show their cards.',
          'At most one player still in has units left, and nobody still owes a call. The rest of the cards are dealt with no more betting.',
        ],
      },
      {
        kind: 'heading',
        text: 'Most pots never reach a showdown',
      },
      {
        kind: 'prose',
        text: 'Most pots end before a showdown, because everyone else folds. So winning a pot and holding the best hand are different things.',
      },
      {
        kind: 'heading',
        text: 'One hand tells you almost nothing',
      },
      {
        kind: 'prose',
        text: 'Before the flop, five shared cards are still to come, so a hand that is well ahead can still lose. That is why this lab judges your decisions, not your results.',
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'equity',
          heroCards: 'AhKs',
          opponents: ['7c7d'],
        },
        caption:
          'Ace-king against a pair of sevens, with all five shared cards to come. Ask the app how often each hand wins: neither is close to certain.',
      },
      {
        kind: 'heading',
        text: 'The seats rotate',
      },
      {
        kind: 'prose',
        text: 'The blinds move with the button, so over a full turn of the table everyone pays the same.',
      },
      {
        kind: 'prose',
        text: 'If an action you expected is missing on your turn, a rule explains why, and the next lesson covers most of them.',
      },
      {
        kind: 'scenarioLink',
        scenarioId: 'fl-board-plays-itself-river',
        prompt: 'The five shared cards make a hand by themselves. Do your own two cards help?',
      },
    ],
    keyTakeaways: [
      'Every hand runs the same way: blinds, two private cards, then four betting rounds.',
      'Your hand is the best five of your two cards and the five shared cards.',
      'Most pots are won because everyone else folded, and one result says little about a decision.',
    ],
    quizId: 'quiz-hand-flow',
    glossaryTerms: [
      'street',
      'blinds',
      'button',
      'showdown',
      'pot',
      'units',
      'preflop',
      'flop',
      'turn',
      'river',
    ],
  },
  {
    id: 'reading-the-board',
    title: 'Reading the board',
    summary:
      'Find your best five cards, know what beats what, and spot the boards that make a strong hand weak.',
    topic: 'hand-reading-and-outs',
    difficulty: 'intro',
    readingOrder: 3,
    estimatedMinutes: 6,
    prerequisites: ['hand-flow'],
    blocks: [
      {
        kind: 'prose',
        text: 'Your hand is the best five cards from your two plus the board: the five shared cards dealt face up. You may use both of yours, one or neither.',
      },
      { kind: 'heading', text: 'What beats what' },
      { kind: 'handRankings' },
      {
        kind: 'prose',
        text: 'In a straight the ace plays high (ten to ace) or low (ace to five), but a straight never wraps round.',
      },
      {
        kind: 'prose',
        text: 'Within a category the higher ranks win, and spare cards called kickers settle ties. Exactly equal hands split the pot, more often than you might expect, because players share five cards.',
      },
      { kind: 'heading', text: 'Read the board in three passes' },
      { kind: 'prose', text: 'Read every board in this order.' },
      {
        kind: 'list',
        ordered: true,
        items: [
          'The board alone. What do the five shared cards make by themselves?',
          'The board plus any two cards. Is a straight, a flush or a full house possible, and what is the best hand anyone could hold?',
          'Your cards. Do they beat the board on its own, and how close are you to the best possible hand?',
        ],
      },
      {
        kind: 'callout',
        tone: 'insight',
        title: 'If your cards change nothing, you are playing the board',
        text: 'Playing the board means your best hand is the five shared cards alone. Every opponent still in has at least that hand. At best you split the pot, and anyone whose own cards improve on the board beats you.',
      },
      {
        kind: 'liveCalculation',
        calculation: { kind: 'equity', heroCards: 'AcKd', board: 'Th9d8c7s6h', opponents: ['5c4d'] },
        caption:
          'This board is a ten-high straight by itself. Ask the app how ace-king does against five-four: neither hand adds anything.',
      },
      { kind: 'heading', text: 'The traps' },
      {
        kind: 'list',
        items: [
          'Five in a row on the board give everyone still in at least that straight. With four in a row, anyone with one card that fits has a straight.',
          'With four of one suit on the board, anyone holding one more of that suit has a flush, and your pair hardly matters.',
          'A paired board makes a full house possible, so a straight or flush is no longer the nuts: the best possible hand.',
          'Your flush may not be the best flush. Only the highest card of the suit not on the board makes yours the best flush.',
          "When you and your opponent share the board's hand, the kicker decides, and a weak kicker can lose a big pot.",
          'A later card can make one of your cards useless. That is counterfeiting.',
        ],
      },
      { kind: 'heading', text: 'Counterfeiting, concretely' },
      {
        kind: 'prose',
        text: 'You hold an ace and a deuce. The flop is an ace, a seven and a deuce. You have two pair, aces and deuces, and you beat anyone whose only pair is aces.',
      },
      {
        kind: 'prose',
        text: 'Then a second seven comes on the turn. Now your best five cards are two aces, two sevens and a fifth card, and so are theirs.',
      },
      {
        kind: 'prose',
        text: "The board's sevens have replaced your deuces, so your deuce is now the lowest kicker there is. Any opponent with an ace and a higher kicker beats you. Your deuces were counterfeited.",
      },
      {
        kind: 'liveCalculation',
        calculation: { kind: 'equity', heroCards: 'Ac2d', board: 'As7h2s7cKs', opponents: ['AdJh'] },
        caption:
          'The same hand with a king on the river. Ask the app how it ends: the king is now the fifth card for both, so the pot is split.',
      },
      {
        kind: 'callout',
        tone: 'misconception',
        title: '"I have two pair" is not a hand',
        text: 'Two pair is a category. Ask which two pair, with which fifth card, and what beats it on this board.',
      },
      { kind: 'heading', text: 'The habit worth building' },
      {
        kind: 'prose',
        text: "On every street, name the board's own best hand, the best hand anyone could hold, and yours.",
      },
      {
        kind: 'scenarioLink',
        scenarioId: 'fl-small-straight-beats-trips',
        prompt: 'You hold a small straight, and they show three aces. Should you call?',
      },
    ],
    keyTakeaways: [
      'Your hand is the best five cards from your two and the board.',
      "Read in three passes: the board's hand, the best possible hand, then yours.",
      'Watch for a paired board, four in a row, four of a suit and counterfeiting.',
    ],
    quizId: 'quiz-reading-the-board',
    glossaryTerms: [
      'hand-ranking',
      'kicker',
      'nuts',
      'counterfeit',
      'playing-the-board',
      'split-pot',
      'board-texture',
      'showdown',
      'overcard',
      'flop',
      'trips',
    ],
  },
  {
    id: 'counting-outs',
    title: 'Outs: clean, dirty and imaginary',
    summary:
      'Count the cards that win you the hand, and see why a card that only improves your hand may not be one.',
    topic: 'hand-reading-and-outs',
    difficulty: 'core',
    readingOrder: 6,
    estimatedMinutes: 8,
    prerequisites: ['reading-the-board'],
    blocks: [
      {
        kind: 'prose',
        text: 'An out is an unseen card that would give you the winning hand. Many count every card that improves them instead, and that gap costs units.',
      },
      {
        kind: 'heading',
        text: 'Counting, carefully',
      },
      {
        kind: 'prose',
        text: "After the flop you know five cards: your two and the three on the board. Every other card is unseen, including your opponents' cards, so count those as possible too. Then list the unseen cards that would make you the winner.",
      },
      {
        kind: 'callout',
        tone: 'misconception',
        title: '"Four to a flush, so every card of my suit is an out"',
        text: 'Only if that card makes you the winner.',
      },
      {
        kind: 'heading',
        text: 'Clean, dirty and imaginary',
      },
      {
        kind: 'list',
        items: [
          'A clean out puts you well in front: after it, you lose at most 1 time in 10.',
          'A dirty out puts you in front, but you can still lose: your opponent may catch up on a later card.',
          'An imaginary out improves your hand and still leaves you behind. It is not an out at all.',
        ],
      },
      {
        kind: 'heading',
        text: 'The extreme case: an out that cannot win',
      },
      {
        kind: 'prose',
        text: 'You hold the ten of hearts and the nine of clubs. The flop is the queen, seven and deuce of hearts, so you have a flush draw: four hearts, needing one more. Your opponent holds the ace of hearts and the king of clubs, so any heart that makes your flush makes theirs higher.',
      },
      {
        kind: 'list',
        items: [
          'No heart is an out. You make your flush and lose with it.',
          'A ten or a nine pairs you and puts you in front. The nine of hearts is the exception, because it also makes their flush.',
          'Even those cards are dirty outs: after them your opponent still wins 3 or 4 times in 10.',
        ],
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'outs',
          heroCards: 'Th9c',
          board: 'Qh7h2h',
          opponentCards: 'AhKc',
        },
        caption: 'Ask the app to sort these outs into clean and dirty against that exact hand.',
      },
      {
        kind: 'heading',
        text: 'The subtler case, which is the common one',
      },
      {
        kind: 'prose',
        text: 'Most spots are milder, and easier to get wrong. You hold the ten and nine of hearts on a flop of the king of spades and the queen and four of hearts.',
      },
      {
        kind: 'prose',
        text: 'Any heart makes you a flush and any jack makes you a straight. Now suppose your opponent holds the ace of hearts and the jack of clubs:',
      },
      {
        kind: 'list',
        items: [
          'They hold one of your hearts, so one fewer can come.',
          'They hold one of your jacks, so one fewer of those too.',
          'Your flush is no longer safe. If a third heart lands on the board on the turn, a fourth on the river gives them the ace-high flush.',
        ],
      },
      {
        kind: 'prose',
        text: 'One card is worse than a miss: a ten pairs you and gives them the highest straight there is.',
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'outs',
          heroCards: 'Th9h',
          board: 'KsQh4h',
          opponentCards: 'AhJc',
        },
        caption:
          'Ask the app for the clean and dirty counts, and see how much of the gap comes from one card in their hand.',
      },
      {
        kind: 'prose',
        text: 'Now give yourself the top card of the suit.',
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'outs',
          heroCards: 'AhKh',
          board: 'Qh7h2c',
          opponentCards: 'QsJd',
        },
        caption:
          'Four to a flush again, plus two cards higher than any on the board. This time you hold the ace of hearts, so no opponent can make a better flush. Ask the app for the split: every card that helps you here is clean, and you already win more than half the time.',
      },
      {
        kind: 'callout',
        tone: 'insight',
        title: 'Holding the top card of your draw is worth more than an extra out',
        text: 'It removes the worst outcome: hitting your hand and losing anyway. It also means your opponent cannot hold that card. That is the plainest example of a blocker: a card you hold that your opponent therefore cannot.',
      },
      {
        kind: 'heading',
        text: 'The cards you should count against yourself',
      },
      {
        kind: 'prose',
        text: 'Some cards help your opponent and not you, such as one that completes their flush while you keep one pair.',
      },
      {
        kind: 'prose',
        text: 'At the table you rarely know their cards, so you think about their range: all the hands a player could hold here. Equity, how often your hand wins if all the cards are dealt, weighs every card against every hand in it. Counting outs is the quick, in-your-head version.',
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'Every out count hides an assumption',
        text: '"I have this many outs" means "against the hand I am assuming, these cards win". Change the assumed hand and the count changes, sometimes to nothing.',
      },
      {
        kind: 'heading',
        text: 'Two streets, one at a time',
      },
      {
        kind: 'prose',
        text: 'On the flop two cards are still to come. You may have to pay again on the turn, and your opponent can improve on the same cards. The next lesson is about the shortcut that turns outs into a percentage, and about both of those problems.',
      },
      {
        kind: 'scenarioLink',
        scenarioId: 'fl-flush-draw-counting-outs',
        prompt: 'You have four hearts. Count your outs, then decide whether to call.',
      },
    ],
    keyTakeaways: [
      'An out is an unseen card that makes you the winner, not just one that improves you.',
      'After a clean out you lose at most 1 time in 10, a dirty out can still lose, and an imaginary out leaves you behind.',
      'Every out count assumes a hand for your opponent: say which.',
    ],
    quizId: 'quiz-counting-outs',
    glossaryTerms: [
      'outs',
      'clean-out',
      'dirty-out',
      'drawing-dead',
      'flush-draw',
      'open-ended-straight-draw',
      'gutshot',
      'backdoor-draw',
      'overcard',
      'blocker',
      'equity',
      'range',
      'reverse-implied-odds',
      'flop',
      'turn',
      'river',
    ],
  },
  {
    id: 'rule-of-2-and-4',
    title: 'The rule of 2 and 4',
    summary: 'A quick way to turn outs into a rough chance of hitting, and which way it is wrong.',
    topic: 'probability-and-equity',
    difficulty: 'core',
    readingOrder: 7,
    estimatedMinutes: 7,
    prerequisites: ['counting-outs'],
    blocks: [
      {
        kind: 'prose',
        text: 'The rule of 2 and 4 turns a count of outs into a rough chance of hitting, fast enough for the table.',
      },
      {
        kind: 'heading',
        text: 'The shortcut',
      },
      {
        kind: 'formula',
        expression:
          'chance of hitting (as a percentage) ~= 2 x outs, with one card to come;  ~= 4 x outs, with two cards to come',
        explanation:
          'Each unseen card is roughly one in fifty, so each out is worth about two percentage points per card to come.',
      },
      {
        kind: 'heading',
        text: 'Why it works',
      },
      {
        kind: 'prose',
        text: 'After the flop you have seen five cards — your two and the three on the board — so forty-seven are unseen from your seat. One out is therefore one chance in forty-seven, which is a little more than two percent. The shortcut rounds forty-seven up to fifty, because dividing by fifty is easy at the table.',
      },
      {
        kind: 'prose',
        text: 'With two cards to come you get two tries, so the shortcut doubles the figure. But you can hit on both cards, and doubling counts that case twice. That pushes the estimate up, while rounding to fifty pushes it down.',
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'ruleOf24',
          outs: 9,
          cardsToCome: 1,
        },
        caption:
          "A flush draw with one card left to come. Ask the app for the shortcut's estimate and the exact figure side by side, and see which way the error points.",
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'ruleOf24',
          outs: 9,
          cardsToCome: 2,
        },
        caption:
          'The same draw with two cards to come. Now the shortcut sits a little above the exact chance of hitting, where with one card it sat a little below.',
      },
      {
        kind: 'heading',
        text: 'Where it is least accurate',
      },
      {
        kind: 'list',
        items: [
          'With many outs. The four-times estimate runs well ahead of the truth, and more outs make it worse.',
          'With one card to come it is slightly low, because fewer than fifty cards are unseen.',
          'When the second card is not free. Facing a flop bet with more betting to come, compare the price with the one-card figure.',
          'When your outs are dirty. Arriving is not winning.',
          'When your opponent can still catch up on the river.',
        ],
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'ruleOf24',
          outs: 15,
          cardsToCome: 2,
        },
        caption:
          'A large combined draw, one drawing to two better hands at once, is where the shortcut is at its worst. Compare the estimate with the exact figure: this is where the rule of 4 most flatters a bad call.',
      },
      {
        kind: 'callout',
        tone: 'misconception',
        title: '"Four times my outs is my equity"',
        text: 'That sentence hides three errors: that every out is clean, that both cards are free, and that hitting means winning. The shortcut estimates the chance of a card arriving. Equity, how often your hand wins if all the cards are dealt, also depends on what your opponent holds.',
      },
      {
        kind: 'heading',
        text: 'Checking it against equity',
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'equity',
          heroCards: '9h8h',
          board: 'Kh4h2c',
          opponents: ['KsQd'],
        },
        caption:
          "A flush draw against top pair, a pair made with the board's highest card. Ask the app for the exact equity and set it beside the rule of 4. Your exact chance of winning is a little higher, partly because the turn and river can pair both your cards.",
      },
      {
        kind: 'heading',
        text: 'What a rough number is for',
      },
      {
        kind: 'prose',
        text: 'A rough number is enough when the decision is not close, and most are not. The shortcut tells you quickly whether the price is clearly fine, clearly wrong, or close enough to need care.',
      },
      {
        kind: 'prose',
        text: 'The next topic supplies the other half of the comparison: how often you must win for a call to break even.',
      },
      {
        kind: 'scenarioLink',
        scenarioId: 'eq-rule-of-four-big-draw-flop',
        prompt: 'Use the shortcut on a big draw, and see where it reads too high.',
      },
    ],
    keyTakeaways: [
      'Multiply your outs by two with one card to come and by four with two.',
      'With one card it reads slightly low; with many outs and two cards it reads high.',
      'The four-times figure assumes both cards are free, and hitting is not winning.',
    ],
    quizId: 'quiz-rule-of-2-and-4',
    glossaryTerms: [
      'rule-of-2-and-4',
      'outs',
      'clean-out',
      'dirty-out',
      'equity',
      'pot-odds',
      'break-even-equity',
      'flush-draw',
      'open-ended-straight-draw',
      'gutshot',
      'implied-odds',
      'flop',
      'river',
    ],
  },
  {
    id: 'pot-odds',
    title: 'Pot odds: the price the pot is offering',
    summary: 'A bet sets a price: how often you must win the pot for a call to break even.',
    topic: 'pot-odds-and-ev',
    difficulty: 'core',
    readingOrder: 8,
    estimatedMinutes: 7,
    prerequisites: ['betting-actions', 'counting-outs'],
    blocks: [
      {
        kind: 'prose',
        text: 'Every bet you face sets a price, called the pot odds. You can work it out from the chips you can see, with no guesswork.',
      },
      {
        kind: 'heading',
        text: 'Two ways to write the price',
      },
      {
        kind: 'prose',
        text: 'You can write the price two ways. The ratio compares the pot with what you must call. The share, called break-even equity, is how often you must win for a call to break even.',
      },
      {
        kind: 'formula',
        expression: 'pot odds as a ratio = (chips in the pot, including their bet) : (chips you must call)',
        explanation:
          "Say it as 'the pot is laying me X to one'. Your cards are not in it: it is about chips only.",
      },
      {
        kind: 'formula',
        expression: 'break-even equity = call / (pot including their bet + call)',
        explanation:
          'Divide what you must call by the pot after your call. Your own call counts, because you get it back when you win. The answer is how often you must win the pot for calling to do no worse than folding.',
      },
      {
        kind: 'liveCalculation',
        title: 'A pot-sized bet',
        calculation: {
          kind: 'potOdds',
          pot: 120,
          toCall: 60,
        },
        caption:
          'A pot-sized bet on the river. There was 60 in the middle and your opponent bet 60. The pot is now 120, and calling costs 60.',
      },
      {
        kind: 'liveCalculation',
        title: 'A half-pot bet',
        calculation: {
          kind: 'potOdds',
          pot: 90,
          toCall: 30,
        },
        caption:
          'A half-pot bet in the same spot: 60 in the middle, and they bet 30. The pot is 90, and calling costs 30.',
      },
      {
        kind: 'liveCalculation',
        title: 'An overbet',
        calculation: {
          kind: 'potOdds',
          pot: 180,
          toCall: 120,
        },
        caption:
          'An overbet, a bet bigger than the pot: 60 in the middle, and they bet 120. The pot is 180, and calling costs 120.',
      },
      {
        kind: 'prose',
        text: 'Across those three, only the size of the bet changed, not your cards or the board. A bigger bet, compared with the pot, asks you to win more often.',
      },
      {
        kind: 'callout',
        tone: 'insight',
        title: 'The price is half the comparison',
        text: "Your equity is the other half: how often your hand wins if all the cards are dealt. It depends on your opponent's range, all the hands they could hold here. Change the range and the equity changes too.",
      },
      {
        kind: 'heading',
        text: 'Putting the two halves together',
      },
      {
        kind: 'list',
        ordered: true,
        items: [
          'Work out the price from the chips. This part is exact.',
          'Estimate your equity against a range you can defend, not the one hand you fear or hope for.',
          'Compare the two. If your equity is above the price, calling gains chips over folding, as long as your assumptions hold.',
          "Say your assumption out loud, such as 'they bet like this with every flush draw and every pair'. If it is wrong, so is the answer.",
        ],
      },
      {
        kind: 'callout',
        tone: 'misconception',
        title: "'I have a draw, so I have to call'",
        text: "A draw does not oblige you to call. The price can be more than the draw is worth. The opposite error is common too: folding a hand that clears a cheap price because it 'feels weak'.",
      },
      {
        kind: 'heading',
        text: 'What the price leaves out',
      },
      {
        kind: 'prose',
        text: 'Break-even equity compares calling with folding, for the chips in the pot now. It assumes the hand ends after this call. Real hands have more streets and more choices, so treat it as a starting point, not a verdict.',
      },
      {
        kind: 'list',
        items: [
          'Implied odds: extra chips you expect to win later if you hit. They make a call better than the price suggests, but only if those chips are likely to come.',
          'Reverse implied odds: chips you expect to lose later with a second-best hand. Hitting your draw and still losing is the costliest way to be right.',
          'Raising: sometimes a raise beats both calling and folding. Pot odds cannot show it, because a raise changes the price instead of paying it.',
          'More players: each extra caller changes both the price and what you must beat, usually in opposite directions.',
          'Position: the same equity is easier to turn into chips when you act last.',
        ],
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'Exact price, estimated equity',
        text: 'A break-even figure is exact: you can count the chips. An equity figure is an estimate against a range you guessed. Never state the second as precisely as the first.',
      },
      {
        kind: 'scenarioLink',
        scenarioId: 'eq-break-even-equity-and-bet-size',
        prompt: 'A bet the size of the pot sets the price. Can your straight draw pay it?',
      },
    ],
    keyTakeaways: [
      'Break-even equity is your call divided by the pot after your call.',
      'A bigger bet, compared with the pot, asks you to win more often.',
      'The price is exact; your equity is an estimate from the range you assume.',
      'Pot odds compare calling with folding, as if no betting came later.',
    ],
    quizId: 'quiz-pot-odds',
    glossaryTerms: ['pot-odds', 'break-even-equity', 'equity', 'implied-odds', 'reverse-implied-odds'],
  },
  {
    id: 'expected-value',
    title: 'Expected value: what a decision is worth',
    summary:
      'EV is the average result of a decision made many times. A call can be worth making even when your hand is behind.',
    topic: 'pot-odds-and-ev',
    difficulty: 'core',
    readingOrder: 9,
    estimatedMinutes: 6,
    prerequisites: ['pot-odds'],
    blocks: [
      {
        kind: 'prose',
        text: 'Expected value, or EV, is the average result of a decision if you made it many times over. It is not a prediction about this hand. It ranks your choices by what each one gains on average.',
      },
      {
        kind: 'heading',
        text: 'How it is computed',
      },
      {
        kind: 'formula',
        expression: 'EV = sum over outcomes of (how often that outcome happens x chips won or lost in it)',
        explanation:
          'Weight each outcome by how often it happens, then add them up. The sum is easy; knowing how often each outcome happens is the hard part.',
      },
      {
        kind: 'formula',
        expression: 'EV of calling = equity x (pot + call) - call',
        explanation:
          'The same as equity x pot - (1 - equity) x call. In words: when you win, you gain the pot; when you lose, you lose your call. Set it to zero and you get break-even equity from the previous lesson.',
      },
      {
        kind: 'heading',
        text: 'Folding is zero',
      },
      {
        kind: 'prose',
        text: 'Every EV is measured against folding, which counts as zero. The chips already in the pot, yours included, are gone, so folding neither wins nor loses them.',
      },
      {
        kind: 'callout',
        tone: 'misconception',
        title: "'I have already put a third of my stack in, so I am committed'",
        text: 'Chips you already put in are gone whether you call or fold, so they cannot be a reason to call. They do make the pot bigger, and a bigger pot lowers your break-even equity. So calling is sometimes right, but because of the price, not because you are committed.',
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'callEv',
          pot: 120,
          toCall: 40,
          equity: 0.4,
        },
        caption:
          'The pot is 120, including their bet, and calling costs 40. Assume that against their range you win 40 times in 100. That equity is an assumption, stated so you can argue with it.',
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'callEv',
          pot: 80,
          toCall: 40,
          equity: 0.2,
        },
        caption:
          'A smaller pot, a bigger bet relative to it, and a hand that wins only 20 times in 100. Watch whether the answer is above or below zero.',
      },
      {
        kind: 'heading',
        text: 'Behind, but worth calling',
      },
      {
        kind: 'prose',
        text: "'Behind' says who would win if the hand stopped now. A good call says the price is worth paying. Say the pot odds ask you to win about a quarter of the time, and you win about a third.",
      },
      {
        kind: 'prose',
        text: "Then calling gains chips, even though you lose most of those pots. That is the most useful thing EV does: it separates 'am I winning now?' from 'is this a good decision?'",
      },
      {
        kind: 'callout',
        tone: 'insight',
        title: 'EV is per decision, not per hand',
        text: 'A hand is a chain of decisions, and each is graded on its own. Grade each decision on what you knew at the time, not on how the hand finished.',
      },
      {
        kind: 'heading',
        text: 'What EV is not',
      },
      {
        kind: 'list',
        items: [
          'Not a promise. A call that gains chips on average can lose ten times in a row.',
          'Not exact. The pot and the bet are exact; the equity is an estimate against an assumed range, and the EV carries that doubt.',
          'Not a full ranking unless you work out every option. Comparing call with fold says nothing about raising.',
          'Not a score for how you played, once the result is in. Results are noisy evidence, which is the subject of the variance lesson.',
        ],
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'The units here are counters, nothing more',
        text: 'In this lab chips are free, resettable and worth nothing at all: they cannot be bought, transferred or redeemed. That is precisely why it is a good place to practise a decision rule. You can be wrong at no cost and repeat the same spot until the reasoning is yours, which is not available anywhere the stakes are real.',
      },
      {
        kind: 'scenarioLink',
        scenarioId: 'eq-flush-draw-turn-small-bet',
        prompt: 'Your flush draw is behind, but the bet is small. Is a call worth it?',
      },
    ],
    keyTakeaways: [
      'EV is the average result of a decision, weighting each outcome by how often it happens.',
      'Folding is zero: the chips already in the pot are not yours to lose.',
      'Set the EV of a call to zero and you get break-even equity.',
      'A hand that is behind can still be a call that gains chips.',
      'EV grades decisions, not results, and is only as good as your range assumption.',
    ],
    quizId: 'quiz-expected-value',
    glossaryTerms: ['expected-value', 'break-even-equity', 'equity', 'pot-odds', 'variance'],
  },
  {
    id: 'fold-equity',
    title: 'Fold equity: a bet that can win twice',
    summary: 'A bet can win two ways: they fold now, or you win when they call. A semi-bluff collects both.',
    topic: 'fold-equity-and-bluffing',
    difficulty: 'core',
    readingOrder: 11,
    estimatedMinutes: 6,
    prerequisites: ['pot-odds', 'expected-value'],
    blocks: [
      {
        kind: 'prose',
        text: 'When you call, you win only by holding the best hand at the end. When you bet, you have two ways to win: your opponent folds, or they call and you still win. Fold equity is what a bet gains because opponents may fold.',
      },
      {
        kind: 'formula',
        expression: 'EV of betting = f x pot + (1 - f) x [e x (pot + bet) - (1 - e) x bet]',
        explanation:
          'Here f is how often they fold, and e is your equity when they call. The first part is the pot you take when they fold; the second is the showdown when they call. It ignores later streets, and it measures a bet against giving up the pot, not against checking.',
      },
      {
        kind: 'heading',
        text: 'What follows from it',
      },
      {
        kind: 'list',
        items: [
          'A hand with no chance to improve can still be a good bet if they fold often enough. That is a pure bluff: a bet with a weak hand, made so opponents fold.',
          'A hand with a draw collects both ways. That is a semi-bluff: a bet with a hand that is behind but can improve.',
        ],
      },
      {
        kind: 'callout',
        tone: 'insight',
        title: 'The same hand, two different questions',
        text: 'Calling asks: is my equity above the price? Betting asks: do the folds plus the showdowns I win add up to more than I risk? The same flush draw can be a bad call against a big bet and a good bet or raise of its own.',
      },
      {
        kind: 'formula',
        expression: 'break-even fold frequency for a pure bluff = bet / (pot + bet)',
        explanation:
          'This is how often a pure bluff must work to break even. Players call it alpha. Bet larger and you need folds more often; bet smaller and you need them less often, though a fold still wins the same pot and smaller bets tend to get fewer of them.',
      },
      {
        kind: 'prose',
        text: 'One minus alpha, the pot divided by pot plus bet, is the minimum defence frequency. It is how often the player facing your bet must continue so your bluffs are not free. It describes a whole strategy, not what to do with one hand.',
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'foldEquity',
          pot: 100,
          betSize: 50,
          foldProbability: 0.5,
          equityWhenCalled: 0.3,
        },
        caption:
          'A semi-bluff: the pot is 100 and you bet 50. Assume they fold 50 times in 100, and that when they call you win 30 times in 100.',
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'foldEquity',
          pot: 100,
          betSize: 50,
          foldProbability: 0.2,
          equityWhenCalled: 0.3,
        },
        caption:
          'The identical bet with the identical cards, against a player who folds far less often. Between these two calculators, only a claim about a person changed.',
      },
      {
        kind: 'heading',
        text: 'The fold rate is a guess',
      },
      {
        kind: 'prose',
        text: 'The pot is a fact, and your bet size is your choice. Your equity when called is an estimate, but it is arithmetic about cards. How often they fold is a guess about how one person reacts.',
      },
      {
        kind: 'prose',
        text: 'So work the decision out twice: once with a low fold guess and once with a high one. If nobody bets again, checking is worth about your equity times the pot: 30 here. If both guesses beat that, you have a bet. If they disagree, your play rests on a read, a guess about this player, so say so.',
      },
      {
        kind: 'callout',
        tone: 'misconception',
        title: "'Bluffing is about nerve'",
        text: 'Bluffing by mood leads to two errors: bluffing the player who never folds, and never bluffing the one who folds to everything.',
      },
      {
        kind: 'heading',
        text: 'Ask which hands fold',
      },
      {
        kind: 'prose',
        text: 'Start from their hands. A bet that folds only hands you already beat gains little. One that folds hands with real equity against you gains a lot, even when it is sometimes called.',
      },
      {
        kind: 'list',
        items: [
          'Board texture, how the shared cards connect: the same bet gets more folds on a board that misses their range.',
          'Position: a bet from the seat that acts last is harder to call, because they must act first again next street.',
          'More opponents: every one of them must fold, so fold equity shrinks fast when several players are in.',
          'Blockers: holding a card their strongest hands need makes those hands less likely, so they fold a little more.',
        ],
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'Fold equity is not a licence either',
        text: 'The formula trusts whatever fold rate you give it. If every bet you consider looks profitable, your fold guess is doing the work.',
      },
      {
        kind: 'scenarioLink',
        scenarioId: 'rk-semi-bluff-raise-on-the-turn',
        prompt: 'Your flush draw cannot afford to call. Could a raise win the pot instead?',
      },
    ],
    keyTakeaways: [
      'A bet wins through folds now and showdowns later; a call cannot make anyone fold.',
      'A pure bluff breaks even at a fold rate of bet divided by pot plus bet.',
      'The fold rate is a guess about a person, so test a low and a high guess.',
    ],
    quizId: 'quiz-fold-equity',
    glossaryTerms: ['fold-equity', 'semi-bluff', 'bluff', 'alpha', 'minimum-defence-frequency'],
  },
  {
    id: 'stack-to-pot-ratio',
    title: 'Stack-to-pot ratio: why depth changes the hand',
    summary:
      'The same cards play differently depending on how much is left to bet compared with the pot. Your bets before the flop choose that.',
    topic: 'bet-sizing-and-spr',
    difficulty: 'core',
    readingOrder: 13,
    estimatedMinutes: 6,
    prerequisites: ['bet-sizing'],
    blocks: [
      {
        kind: 'prose',
        text: 'Two players, the same cards and the same flop, and the hand can still play out two ways. The reason is usually the stack-to-pot ratio, or SPR: the smaller stack divided by the pot. It decides how many decisions are left, and how big they can be.',
      },
      {
        kind: 'formula',
        expression: 'SPR = effective stack / pot',
        explanation:
          'Measure it at the start of a street, usually the flop. The effective stack is the smaller of the two stacks: the most that can change hands. With several opponents there is one ratio for each, and the shortest stack usually drives what happens.',
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'spr',
          effectiveStack: 20,
          pot: 20,
        },
        caption:
          'A raised and re-raised pot: 20 in the middle and only 20 left. Count how many bets fit in what is left.',
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'spr',
          effectiveStack: 260,
          pot: 20,
        },
        caption: 'A quietly played pot: the same 20 in the middle, but the shorter stack still has 260 left.',
      },
      {
        kind: 'heading',
        text: 'Low ratio: one decision left',
      },
      {
        kind: 'prose',
        text: 'When only about one pot-sized bet is left, the hand comes down to one question: do you continue or not? Your opponent has no room to keep betting over three streets. A draw has no room to get paid when it hits.',
      },
      {
        kind: 'prose',
        text: 'So top pair, a pair made with the highest card on the board, is enough to continue far more often than with deep stacks. With so little left, losing to a better hand costs you only about one more bet.',
      },
      {
        kind: 'prose',
        text: 'Draws suffer at a low ratio for the mirror reason. A draw pays now for a payoff later, and the payoff is capped by what is left. With almost nothing left, implied odds have nowhere to come from, so the draw has only its pot odds now.',
      },
      {
        kind: 'heading',
        text: 'High ratio: one pair is fragile',
      },
      {
        kind: 'prose',
        text: 'Each called pot-sized bet triples the pot, so three of them cost 1, 3 and 9 pots: 1 + 3 + 9 = 13. At a ratio of 13, three pot-sized bets still fit, one for each street, and top pair must survive them all. Hands that sometimes make something huge gain as the ratio rises, and so does position.',
      },
      {
        kind: 'callout',
        tone: 'insight',
        title: 'The same hand, two different jobs',
        text: 'At a low ratio, top pair is a hand you are happy to put all your chips in with. At a high ratio, you would like to win a medium pot with it and avoid a huge one. Both statements are about how much is left, not about the cards.',
      },
      {
        kind: 'heading',
        text: 'You choose the ratio preflop',
      },
      {
        kind: 'prose',
        text: 'The ratio comes from how big the pot got preflop, compared with the stacks. Bigger raises and more callers make the pot bigger and the ratio lower, which keeps later decisions simple. A small pot keeps the ratio high and leaves more decisions to make.',
      },
      {
        kind: 'prose',
        text: 'Neither is always better. If you would rather put your chips in with a strong pair than play three streets, a low ratio suits you. If you expect to out-play your opponent later in the hand, a high one does.',
      },
      {
        kind: 'list',
        items: [
          'The effective stack is the smaller stack, so against a short stack the ratio is low however deep you are.',
          'A low ratio rewards hands that make a strong pair and punishes hands that need a lot left to get paid.',
          'A high ratio rewards implied odds, position, and being willing to fold a strong-looking hand when their bets stop fitting a hand you beat.',
          'Antes and bigger blinds grow the pot before the flop too, so the same chip count gives a lower ratio when the blinds are higher.',
        ],
      },
      {
        kind: 'callout',
        tone: 'misconception',
        title: "'Top pair is a strong hand'",
        text: 'It is strong at some depths and only fair at others, with the same two cards.',
      },
      {
        kind: 'scenarioLink',
        scenarioId: 'rk-low-spr-commit-top-pair',
        prompt: 'You hold top pair with less than one pot left to bet. Call, fold or go all in?',
      },
    ],
    keyTakeaways: [
      'SPR is the effective stack divided by the pot, and the effective stack is the smaller one.',
      'At a low ratio strong pairs are comfortable and draws are poorly paid. At a high ratio one pair is fragile.',
      'Preflop raise sizes and the number of callers choose the ratio before you see the flop.',
    ],
    quizId: 'quiz-stack-to-pot-ratio',
    glossaryTerms: [
      'spr',
      'effective-stack',
      'implied-odds',
      'equity-realisation',
      'pot-odds',
      'preflop',
      'flop',
      'stack',
    ],
  },
  {
    id: 'sample-size-and-risk-of-ruin',
    title: 'Sample size and risk of ruin',
    summary:
      'How many hands it takes before results mean anything, and how big a bankroll you need to survive the wait.',
    topic: 'variance-and-bankroll',
    difficulty: 'advanced',
    readingOrder: 16,
    estimatedMinutes: 10,
    prerequisites: ['variance'],
    blocks: [
      {
        kind: 'prose',
        text: 'How many hands before your results mean anything? How big a bankroll, the total chips kept for playing, do you need so a bad stretch does not end things first? Both answers come from comparing your edge with the noise around it.',
      },
      {
        kind: 'heading',
        text: 'More hands than you think',
      },
      {
        kind: 'formula',
        expression:
          'width of the uncertainty around a win rate is proportional to standard deviation / square root of (hands / 100)',
        explanation:
          'The square root is the whole story. To halve your uncertainty you need four times the hands; to divide it by ten you need a hundred times as many. Your win rate, the average you win per 100 hands, stays the same, so the signal improves painfully slowly against the noise.',
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'variance',
          winRateBbPer100: 3,
          standardDeviationBbPer100: 90,
          hands: 20000,
        },
        caption:
          'A win rate of 3 big blinds per 100 hands and a standard deviation of 90, over 20,000 hands. Many players would call that a meaningful sample. Read the bounds as what an ordinary result could look like.',
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'variance',
          winRateBbPer100: 3,
          standardDeviationBbPer100: 90,
          hands: 500000,
        },
        caption:
          'The same win rate of 3 and standard deviation of 90, over 500,000 hands: a sample most players never reach. Check bounds like these before trusting any win-rate claim, including your own.',
      },
      {
        kind: 'callout',
        tone: 'misconception',
        title: "'I have twenty thousand hands, so I know my win rate'",
        text: "You know an interval, the range your true win rate probably lies in, and it usually holds both a decent winner and a loser. Quoting the midpoint as fact throws away the honest part. The true sentence is longer: 'my results fit anything between these two numbers'.",
      },
      {
        kind: 'heading',
        text: 'Risk of ruin',
      },
      {
        kind: 'prose',
        text: 'Now the second question. Say your edge is real, you always play the same blinds, and you play until the bankroll is gone or grows without limit. A standard model says how often it is gone first: that is the risk of ruin, the chance of losing your whole bankroll.',
      },
      {
        kind: 'formula',
        expression:
          'risk of ruin is approximately e^(-2 x win rate x bankroll / standard deviation^2), with the bankroll in big blinds and both rates per 100 hands',
        explanation:
          'The exponent is the part in brackets, the power e is raised to. Risk falls exponentially as the bankroll grows, and with the edge: each extra slice cuts it by the same fraction. It rises with the standard deviation, which enters the exponent squared, so swings move the exponent most.',
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'riskOfRuin',
          bankrollBb: 1000,
          winRateBbPer100: 3,
          standardDeviationBbPer100: 90,
        },
        caption:
          'A bankroll of 1000 big blinds, a win rate of 3 big blinds per 100 hands and a standard deviation of 90. The answer surprises most people.',
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'riskOfRuin',
          bankrollBb: 3000,
          winRateBbPer100: 3,
          standardDeviationBbPer100: 90,
        },
        caption: 'Three times the bankroll, with the same edge and the same variance.',
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'riskOfRuin',
          bankrollBb: 1000,
          winRateBbPer100: 9,
          standardDeviationBbPer100: 90,
        },
        caption:
          'Back to the smaller bankroll, with three times the edge instead. It lands in the same place as tripling the bankroll did, because bankroll and win rate enter the exponent in exactly the same way.',
      },
      {
        kind: 'prose',
        text: 'Tripling your edge and tripling your bankroll cut the risk by the same amount, and the second is open to everyone. Because the standard deviation is squared, halving your swings does more than doubling your bankroll or your edge.',
      },
      {
        kind: 'heading',
        text: 'What the model assumes',
      },
      {
        kind: 'list',
        items: [
          'A fixed win rate. Yours moves with the games you choose, your focus, and what you have learned.',
          'Independent results with a normal, bell-shaped spread. Poker has fat tails, rare huge swings, because the biggest pots are far bigger than average. Fat tails make this model optimistic.',
          'No change of blinds, ever. Moving down to smaller blinds when the bankroll shrinks lowers the real risk. Moving up when it grows raises it again, so neither is free.',
          'A player who never tilts. The formula has no term for the decisions you make after a bad hour, and those are usually the costly ones.',
          "Playing for ever. Nobody's actual goal is 'ruin or endless growth', so do not quote the output as a plan.",
        ],
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'This is a model of risk, not advice about money',
        text: 'Nothing in this lab involves money, deposits, prizes or anything that can be cashed out; the units are free and you can reset them whenever you like. Risk of ruin is taught here because it is the clearest example of a general truth: when an activity has a small edge and large swings, the size of the buffer you need is set by the swings rather than by the edge. That pattern shows up in plenty of decisions that have nothing to do with cards.',
      },
      {
        kind: 'heading',
        text: 'Putting the two together',
      },
      {
        kind: 'prose',
        text: 'Sample size says how long to wait before results become evidence. Risk of ruin says how big a bankroll that wait needs. The more variance in the game, the longer the wait and the bigger the bankroll.',
      },
      {
        kind: 'prose',
        text: 'So raise your edge and cut your swings where you can. Meanwhile, judge yourself on decisions: they are the only signal that arrives quickly enough to learn from.',
      },
    ],
    keyTakeaways: [
      'Uncertainty about a win rate shrinks with the square root of the hands, so halving it takes four times as many.',
      'Risk of ruin falls exponentially with bankroll and with edge, and rises with the standard deviation, which enters the exponent squared and makes it dominant.',
      'The model assumes a fixed edge, normal results, unchanged blinds, no tilt and infinite play, and those assumptions do not all point the same way. Fat tails and tilt make the real risk higher than the number shown. Moving down when the bankroll shrinks, and playing a finite stretch rather than for ever, both make it lower.',
    ],
    quizId: 'quiz-sample-size-and-risk-of-ruin',
    glossaryTerms: ['sample-size', 'risk-of-ruin', 'bankroll', 'standard-deviation', 'variance'],
  },
  {
    id: 'tournament-chips-and-icm',
    title: 'Tournaments: chips stop being units of value',
    summary:
      'Once prizes are paid by finishing place, chips can stop being worth a fixed amount each. That changes how you play short and deep stacks.',
    topic: 'tournaments',
    difficulty: 'advanced',
    readingOrder: 17,
    estimatedMinutes: 9,
    prerequisites: ['expected-value', 'stack-to-pot-ratio'],
    blocks: [
      {
        kind: 'prose',
        text: "Until now a chip has been a chip: winning one is worth as much as losing one. A tournament's payout schedule, its prizes by finishing place, breaks that, and several earlier conclusions change.",
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'Nothing of value is awarded here',
        text: 'The tournaments in this lab award no money, no prizes and nothing transferable. A payout schedule appears only as arithmetic to reason about, in the same way a physics problem talks about a falling brick without anybody dropping one. That is enough to study the mathematics, which is the interesting part, and the mathematics turns up wherever a result is converted into a reward through a schedule rather than a straight line.',
      },
      {
        kind: 'heading',
        text: 'Why chips change value',
      },
      {
        kind: 'prose',
        text: 'In a tournament your stack turns into a share of a fixed prize pool, and each extra chip adds less as the stack grows. Doubling a tiny stack helps a lot; doubling a big one helps less, since first place pays the same however many chips you hold.',
      },
      {
        kind: 'formula',
        expression:
          'expected prize = sum over finishing places of (chance of finishing there x prize for that place)',
        explanation:
          'The independent chip model, or ICM, estimates those chances from the stacks alone. Your chance of finishing first is your share of the chips in play, and later places follow by the same rule among the players left.',
      },
      {
        kind: 'list',
        items: [
          'The payout schedule is the list of prizes still to be won, one for each player left. When the payout schedule pays second place more than last place, a coin flip for all your chips is a loss in prize terms. On such a schedule each chip you can win is worth less than each chip you can lose.',
          'Heads-up it is different: with two players the model is exactly linear in stack size, so a chip-neutral flip is prize-neutral too. Linear means every chip is worth the same. A winner-take-all prize is the other linear case, and so is any schedule that pays every place below first the same.',
          'Survival has value of its own, which it never has outside a tournament. So folding is sometimes right where the chip count alone says call.',
          'A big stack can pressure a medium one, because being knocked out costs the medium stack far more than the big stack risks.',
          'The break-even equity from the chip arithmetic understates what you need when calling risks elimination. How much it understates depends on the payout schedule and on the other stacks, so it is not a fixed markup you can memorise. And heads-up, where the model is linear, it understates by nothing at all.',
        ],
      },
      {
        kind: 'callout',
        tone: 'misconception',
        title: "'ICM says fold'",
        text: 'ICM is a model, not an oracle: it ignores position, the size of the blinds, skill and how the next hands are played. Trust the shape of its answer, that risking elimination costs more than the chips suggest, more than its exact size.',
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'icm',
          stacks: [300, 100],
          payouts: [70, 30],
        },
        caption:
          'Two players, stacks 300 and 100, prizes 70 and 30. Chip share is 75 / 25. Prize equity is 60 / 40: the short stack is worth more than its chips, as second place gets 30 regardless; only 40 follows the chips.',
      },
      {
        kind: 'heading',
        text: 'Stacks in big blinds',
      },
      {
        kind: 'prose',
        text: 'The blinds climb, so the same chips make a deep stack at one level and a short one two levels later. So measure a stack in big blinds: how many bets it holds. A hundred big blinds has room for real decisions on every street to the river; ten has room for one decision.',
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'spr',
          effectiveStack: 98,
          pot: 6,
        },
        caption:
          'In big blinds, a 100 big blind stack raised to 2 and both blinds called: 98 left, 6 in the middle. Several streets of decisions are still ahead.',
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'spr',
          effectiveStack: 10,
          pot: 6,
        },
        caption:
          'The same preflop action from a 12 big blind stack: 10 left, 6 in the middle. Barely more than one pot-sized bet is left, so the flop is close to the last decision.',
      },
      {
        kind: 'prose',
        text: 'That is the same arithmetic as the stack-to-pot ratio lesson. What tournaments add is that the ratio drifts down by itself as the blinds and antes rise, even if you fold every hand.',
      },
      {
        kind: 'heading',
        text: 'Short stacks: all-in or fold',
      },
      {
        kind: 'prose',
        text: 'With very few big blinds, the in-between actions stop making sense. Raise a quarter of your stack and fold to a re-raise, and you throw away chips you cannot spare. Raise and then call the rest, and you have moved all-in with extra steps and less fold equity.',
      },
      {
        kind: 'prose',
        text: 'So the choice shrinks to two: all-in or fold. That plan is called push/fold. Its answers are clearer, but they still depend on how often you assume opponents call.',
      },
      {
        kind: 'list',
        items: [
          'Moving all-in first carries fold equity; calling an all-in carries none. That is the main reason a short stack would rather be the one who bets.',
          'Whether you have more chips than your opponent, and so cover them, matters more than most players expect. Only the covered stack can be knocked out.',
          'The chip price to call an all-in is exact, and it is the floor, not the requirement, once elimination is at stake.',
        ],
      },
      {
        kind: 'heading',
        text: 'The bubble and the pay jumps',
      },
      {
        kind: 'prose',
        text: 'The gap between chips and prize value matters most where the payouts jump: just before the first paid place (the bubble) and near the end. There, being knocked out costs the most compared with the chips you could win. So most players rightly avoid risking elimination, and anyone with chips to spare can pressure them.',
      },
      {
        kind: 'callout',
        tone: 'insight',
        title: 'Two games, one deck',
        text: 'Equity, pot odds and fold equity are computed the same way in and out of tournaments. What changes is that the answer becomes prize value before you compare options, and that is the heart of tournament strategy.',
      },
      {
        kind: 'scenarioLink',
        scenarioId: 'rk-nine-big-blinds-call-or-fold',
        prompt: 'The small blind goes all in for nine big blinds. Call or fold?',
      },
    ],
    keyTakeaways: [
      'A payout schedule turns chips into prize value along a curve that bends down, so chips won are usually worth less each than chips risked.',
      'ICM estimates finishing chances from the stacks alone: trust its direction, not its decimals.',
      'The chip break-even figure is a floor: when calling risks elimination, you need at least that, and usually more.',
    ],
    quizId: 'quiz-tournament-chips-and-icm',
    glossaryTerms: ['icm', 'push-fold', 'm-ratio', 'effective-stack', 'ante', 'river', 'stack'],
  },
];

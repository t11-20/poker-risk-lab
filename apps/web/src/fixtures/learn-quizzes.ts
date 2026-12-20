/**
 * The quiz attached to each fixture lesson, covering every question kind and every numeric `field`. A
 * `Quiz` has no field for a score, a pass mark or a streak, deliberately, and `QuizRunner` adds none.
 * Copied verbatim from `packages/content/data`, with no computed figure: see `learn-glossary.ts`.
 */

import type { Quiz } from '@prl/contracts';

export const LEARN_QUIZZES: readonly Quiz[] = [
  {
    id: 'quiz-hand-flow',
    title: 'How a hand unfolds',
    topic: 'rules-and-flow',
    lessonId: 'hand-flow',
    questions: [
      {
        kind: 'multipleChoice',
        id: 'hand-flow-q1',
        prompt:
          'A hand has reached the river with two players still in. How many cards has each player been dealt face down, and how many community cards are showing?',
        options: [
          'Two face down, five community cards',
          'Two face down, four community cards',
          'Three face down, five community cards',
          'Two face down, three community cards',
        ],
        correctIndex: 0,
        explanation:
          'Each player gets two private cards. The community cards come three on the flop, one on the turn and one on the river. By the river there are five, and each player makes the best five-card hand from seven.',
        optionNotes: [
          'Correct: two private cards and five community cards, which is seven cards to make five from.',
          'Four community cards is the turn, one street earlier.',
          "Hold'em always deals exactly two private cards.",
          'Three community cards is the flop. The turn and the river each add one more.',
        ],
      },
      {
        kind: 'multipleChoice',
        id: 'hand-flow-q2',
        prompt: 'How many betting rounds are there in a hand that goes all the way to a showdown?',
        options: ['Three', 'Five', 'Four', 'Two'],
        correctIndex: 2,
        explanation:
          'There is a round before the flop, then one after each of the flop, the turn and the river: four in all. Each time new cards arrive, players get to act on them.',
        optionNotes: [
          'Three forgets the round before the flop.',
          'Five would need a fifth street. There is one round before the flop and one after each deal of shared cards.',
          'Correct: preflop, flop, turn and river.',
          'Each of the three deals of shared cards has its own round, plus the one before the flop.',
        ],
      },
      {
        kind: 'multipleChoice',
        id: 'hand-flow-q3',
        prompt: 'Before the flop, the action starts left of the big blind. Who acts first on the flop?',
        options: [
          'The player who bet last on the previous street',
          'Whoever was dealt in first',
          'The player on the button',
          'The first player still in the hand to the left of the button',
        ],
        correctIndex: 3,
        explanation:
          'From the flop on, action starts with the first player still in to the left of the button and ends with the button. Before the flop the blinds have already put units in, so they act at the end of that round.',
        optionNotes: [
          'The order is fixed by seat, not by who bet last.',
          'The order of the deal has no effect on the order of betting.',
          'The button acts last after the flop, not first.',
          'Correct: the button acts last after the flop, so action starts with the nearest player still in on its left.',
        ],
      },
      {
        kind: 'multipleChoice',
        id: 'hand-flow-q4',
        prompt: 'On the turn, one player bets and everybody else folds. What happens next?',
        options: [
          'The bettor wins the pot immediately and does not have to show their cards',
          'The bettor wins the pot but must show their cards',
          'The river is dealt anyway to settle the hand',
          'The pot is split between everyone who was still in on the flop',
        ],
        correctIndex: 0,
        explanation:
          'A hand ends when only one player remains. That player wins the pot without showing. So a bet can win two ways: at a showdown, or when everyone else folds.',
        optionNotes: [
          'Correct: with no showdown, they never have to show their cards.',
          'Players show cards only at a showdown, when two or more are still in.',
          'With one player left there is nothing to settle, so no more cards are dealt.',
          'Folding gives up any claim on the pot, on any street.',
        ],
      },
    ],
    reviewAdvice:
      'If any of these felt unsure, reread the order of the streets and who acts first. Every later lesson builds on that order.',
  },
  {
    id: 'quiz-counting-outs',
    title: 'Counting and discounting outs',
    topic: 'hand-reading-and-outs',
    lessonId: 'counting-outs',
    questions: [
      {
        kind: 'multipleChoice',
        id: 'counting-outs-q1',
        prompt:
          'You hold two hearts and exactly two hearts are on the flop. How many unseen cards complete your flush?',
        options: ['Nine', 'Eleven', 'Thirteen', 'Four'],
        correctIndex: 0,
        explanation:
          'There are thirteen cards of each suit. You can see four of them: two in your hand and two on the board. Every heart left makes your flush, and that subtraction is the whole method.',
        optionNotes: [
          'Correct: thirteen in the suit, minus the four you can see.',
          'Eleven takes away only two of the four hearts you can see.',
          'Thirteen is the whole suit, before removing the ones you can see.',
          'Four is how many hearts you can see, not how many are left.',
        ],
      },
      {
        kind: 'multipleChoice',
        id: 'counting-outs-q2',
        prompt:
          'You have a flush draw and a straight draw, and one card would complete both at once. How should you count that card?',
        options: [
          'As two outs, since it makes two different hands',
          'As one out, because one card can only arrive once',
          'As half an out, since you cannot use both hands',
          'It should not be counted at all',
        ],
        correctIndex: 1,
        explanation:
          'Outs are cards, not hands. One card is one out, however many ways it helps you. Counting overlapping outs twice is one of the commonest ways to count too high.',
        optionNotes: [
          'Only one of that card is left, so it can arrive only once.',
          'Correct: one card is one out, however many draws it completes.',
          'Nothing is fractional here: the card arrives or it does not.',
          'It is an out, and often one of your best, because it makes the stronger hand.',
        ],
      },
      {
        kind: 'multipleChoice',
        id: 'counting-outs-q3',
        prompt:
          'Some cards that improve your hand would still leave you second best against the hands your opponent most likely holds. What should you do with those cards?',
        options: [
          'Count them fully; an improvement is an improvement',
          "Count them twice, because they also make your opponent's hand less likely",
          'Ignore all outs unless they make the best possible hand',
          'Discount them, and be explicit that you are doing so and why',
        ],
        correctIndex: 3,
        explanation:
          "An out helps only if it wins. A card that leaves you second best costs you units, because you keep paying with a losing hand. Discounting is a judgment, so say it aloud: 'I count these as two-thirds, because I think a third of their hands still beat me.'",
        optionNotes: [
          'Counting every improvement makes a draw look far better than it is.',
          'Cards that help you do not make their hand less likely. That idea, blockers, is about cards you already hold.',
          'Demanding the best possible hand is too strict and throws away good outs.',
          'Correct: discount them, and say what you are assuming.',
        ],
      },
      {
        kind: 'numeric',
        id: 'counting-outs-q4',
        prompt:
          'You hold Th 9h, the board is Ah 7h 2c 4d, and your opponent has turned over As Ks, so only the river is left. How many of the remaining cards give you the winning hand?',
        calculation: {
          kind: 'outs',
          heroCards: 'Th9h',
          board: 'Ah7h2c4d',
          opponentCards: 'AsKs',
        },
        field: 'cleanCount',
        unit: 'count',
        tolerance: 0.5,
        explanation:
          'First ask what beats a pair of aces, then count the cards that give you it, leaving out every card you can see. Pairing one of your own cards does not beat them, so those cards are not outs. With one card to come, an out is simply a card that wins.',
      },
      {
        kind: 'decision',
        id: 'counting-outs-q5',
        prompt:
          "You hold two cards of one suit, and two more of that suit are on the board: it looks like an ordinary flush draw. But your opponent's cards are face up, and they hold two higher cards of the same suit. Guess whether to call or fold, since a later lesson teaches the price, then ask where your winning chances come from.",
        scenarioId: 'eq-dominated-flush-draw-turn',
        explanation:
          'The cards that complete your flush give your opponent a better one, so they are not outs. Your winning chances come from elsewhere, and the app counts them for you. At the table you would have to guess how often they hold two of your suit.',
      },
    ],
    reviewAdvice:
      'Counting outs is easy subtraction plus an honest judgment of which cards really win. Try the numeric question again as if your opponent held two black aces, and watch the count move.',
  },
  {
    id: 'quiz-rule-of-2-and-4',
    title: 'The rule of 2 and 4',
    topic: 'probability-and-equity',
    lessonId: 'rule-of-2-and-4',
    questions: [
      {
        kind: 'multipleChoice',
        id: 'rule24-q1',
        prompt: 'Why does multiplying your outs by 2 approximate your chance of hitting on the next card?',
        options: [
          'Because roughly fifty cards are unseen, so each single out is worth about two percent of them',
          'Because probabilities double on each street',
          "Because half of your outs will already be in another player's hand",
          'Because two cards are dealt on every street',
        ],
        correctIndex: 0,
        explanation:
          'After the flop about fifty cards are unseen, so any one card is close to one in fifty: about two percent. Multiply by the number of cards that help you and you have a quick estimate.',
        optionNotes: [
          'Correct: one unseen card in roughly fifty is about two percent, so outs times two is a chance.',
          'Nothing doubles between streets. The rule doubles because two cards are to come, not because chances grow.',
          'Cards in other hands are unseen by you, so they are rightly counted with the deck.',
          'The turn and the river are one card each; the flop is three at once.',
        ],
      },
      {
        kind: 'numeric',
        id: 'rule24-q2',
        prompt:
          'Nine cards would win you the hand, and both the turn and the river are still to come. What percentage does the rule of 2 and 4 estimate?',
        calculation: {
          kind: 'ruleOf24',
          outs: 9,
          cardsToCome: 2,
        },
        field: 'estimatePercent',
        unit: 'percent',
        tolerance: 1,
        explanation:
          "With two cards to come, multiply the outs by four. Enter the rule's estimate, not a more exact figure; a later question is about where it goes wrong.",
      },
      {
        kind: 'numeric',
        id: 'rule24-q3',
        prompt:
          'Same hand one street later: you still have nine winning cards, but only the river is to come. What does the rule estimate now?',
        calculation: {
          kind: 'ruleOf24',
          outs: 9,
          cardsToCome: 1,
        },
        field: 'estimatePercent',
        unit: 'percent',
        tolerance: 1,
        explanation:
          'With one card left, the multiplier is two. Seeing one card instead of two roughly halves your chance, which is why the price worth paying differs between the flop and the turn. Nothing about your hand changed.',
      },
      {
        kind: 'multipleChoice',
        id: 'rule24-q4',
        prompt: 'When is the times-four version of the rule most likely to mislead you?',
        options: [
          'When you have many outs, or when you will probably face another bet on the turn',
          'When you have very few outs',
          'When your opponent is bluffing',
          'When the pot is small',
        ],
        correctIndex: 0,
        explanation:
          'With many outs, times four runs high. It also assumes you see both cards, which holds only if someone is all-in or the betting stops. If another bet is coming on the turn, your flop call pays for one card, not two.',
        optionNotes: [
          'Correct: big out counts make it run high, and the second card is not free if more betting comes.',
          'With few outs the estimate is close; that is where the rule works best.',
          'A bluff changes what you are drawing against, not the arithmetic.',
          'The pot changes the price you compare against, not the estimate.',
        ],
      },
      {
        kind: 'numeric',
        id: 'rule24-q5',
        prompt:
          'You hold Th 9h, the flop is Ah 7h 2c, and your opponent shows you As Ks. Estimate your equity, the share of the pot your hand is worth, with the rule of 4 first. Then work it out exactly: what is it?',
        calculation: {
          kind: 'equity',
          heroCards: 'Th9h',
          board: 'Ah7h2c',
          opponents: ['AsKs'],
        },
        field: 'heroEquity',
        unit: 'percent',
        tolerance: 5,
        explanation:
          'Write your estimate down before you look at the exact figure, then note which way you were wrong. The estimate runs high when some outs do not win or your opponent improves. It runs low when it misses ways to win you never counted, such as pairing both your cards.',
      },
    ],
    reviewAdvice:
      'Treat the rule as a fast estimate whose error you can describe. If you can say why the four-times version runs high with big draws, and why it assumes a free second card, you have what matters.',
  },
  {
    id: 'quiz-pot-odds',
    title: 'Reading the price',
    topic: 'pot-odds-and-ev',
    lessonId: 'pot-odds',
    questions: [
      {
        kind: 'multipleChoice',
        id: 'pot-odds-q1',
        prompt: 'Which of these describes break-even equity?',
        options: [
          'The chance that you hold the best hand right now',
          'How often you must win the pot for calling to do no better or worse than folding',
          'The share of the pot that already belongs to you',
          'The chance that your opponent is bluffing',
        ],
        correctIndex: 1,
        explanation:
          'Break-even equity is the price, written as how often you must win. It comes from the chips alone: your call, over the pot after your call. Your cards and theirs play no part.',
        optionNotes: [
          'That is a separate question. You can be behind and still clear the price.',
          'Correct: at that rate, calling and folding come out level.',
          'None of the pot is yours until you win it, which is why folding is worth zero.',
          'Bluffs affect your equity. Break-even equity comes from the chips alone.',
        ],
      },
      {
        kind: 'numeric',
        id: 'pot-odds-q2',
        prompt:
          'There was 50 in the middle on the river, and your opponent bet 50. The pot is now 100, and calling costs 50. What share of the time must you win the pot for calling to break even?',
        calculation: {
          kind: 'potOdds',
          pot: 100,
          toCall: 50,
        },
        field: 'breakEvenEquity',
        unit: 'percent',
        tolerance: 1.5,
        explanation:
          'Divide what you must put in by the pot after your call. Your own call counts, because you get it back when you win. Work it out each time: the same sum handles every bet size.',
      },
      {
        kind: 'numeric',
        id: 'pot-odds-q3',
        prompt:
          'Same river, different size. There was 60 in the middle, and your opponent bet 120. The pot is 180, and calling costs 120. What share of the time must you win now?',
        calculation: {
          kind: 'potOdds',
          pot: 180,
          toCall: 120,
        },
        field: 'breakEvenEquity',
        unit: 'percent',
        tolerance: 1.5,
        explanation:
          'Use the same fraction with the new numbers. Your cards and the board did not change; only the bet size did. That is why bet size is a lever.',
      },
      {
        kind: 'numeric',
        id: 'pot-odds-q4',
        prompt:
          "On the turn the pot is 90, including your opponent's bet, and calling costs 30. As 'how many to one', what price is the pot laying you?",
        calculation: {
          kind: 'potOdds',
          pot: 90,
          toCall: 30,
        },
        field: 'oddsRatio',
        unit: 'ratio',
        tolerance: 0.2,
        explanation:
          'The ratio compares the pot with what you must call. Enter one number: two and a half to one would be 2.5. The ratio and the share carry the same information.',
      },
      {
        kind: 'multipleChoice',
        id: 'pot-odds-q5',
        prompt:
          'You work out that the price asks for about a quarter. You estimate your equity against their range at about a third. What follows?',
        options: [
          'Calling is the optimal play',
          'Under your range assumption, calling gains chips over folding; raising might do better, and the assumption could be wrong',
          'Your hand is a favourite to win the pot',
          'You should call every time you are in this spot',
        ],
        correctIndex: 1,
        explanation:
          'Clearing the price means calling beats folding, and nothing more. Your equity rests on an assumed range, which could be wrong. Raising was not compared, and sometimes it beats both.',
        optionNotes: [
          "'Optimal' is a claim about every action. You compared only two.",
          'Correct: it beats folding if your assumption holds. Raising was not compared.',
          'Winning a third of the time is not a favourite. You lose this pot more often than you win it, and the call still gains chips.',
          'Too strong. Change their range or their bet size and the answer changes.',
        ],
      },
    ],
    reviewAdvice:
      'The price is exact arithmetic, so practise it until it is automatic. The equity is an estimate from a range you chose, and that is where the real thinking is.',
  },
  {
    id: 'quiz-expected-value',
    title: 'What a decision is worth',
    topic: 'pot-odds-and-ev',
    lessonId: 'expected-value',
    questions: [
      {
        kind: 'numeric',
        id: 'ev-q1',
        prompt:
          "The pot is 120, including your opponent's bet, and calling costs 40. Assume that against their range you win the pot 40 times in 100. In chips, what is the expected value of calling rather than folding?",
        calculation: {
          kind: 'callEv',
          pot: 120,
          toCall: 40,
          equity: 0.4,
        },
        field: 'ev',
        unit: 'chips',
        tolerance: 3,
        explanation:
          'There are two outcomes. When you win, you gain the pot; when you lose, you lose your call. Weight each by how often it happens and add them, remembering that the equity was assumed.',
      },
      {
        kind: 'numeric',
        id: 'ev-q2',
        prompt:
          'A different spot: the pot is 80, including their bet, and calling costs 40. This time you win only 20 times in 100. In chips, what is the expected value of calling? The answer may be negative.',
        calculation: {
          kind: 'callEv',
          pot: 80,
          toCall: 40,
          equity: 0.2,
        },
        field: 'ev',
        unit: 'chips',
        tolerance: 3,
        explanation:
          'Same two outcomes, worse numbers: a bigger bet compared with the pot, and less equity. A negative answer means folding is better by that many chips on average. It does not mean the call loses every time.',
      },
      {
        kind: 'multipleChoice',
        id: 'ev-q3',
        prompt: 'Why is folding treated as an expected value of zero?',
        options: [
          'Because folding costs you the pot',
          'Because the chips already in the pot are not yours, so folding neither wins nor loses them',
          'Because folding costs you the chips you put in earlier in the hand',
          'Because folding is always the safest option',
        ],
        correctIndex: 1,
        explanation:
          'The pot is not yours until you win it. Folding gives up a chance at it without paying anything more. Chips you put in earlier are already in the pot.',
        optionNotes: [
          'You cannot lose what you never owned. Turning down a chance at the pot is not paying for it.',
          'Correct: folding is the do-nothing choice, the zero that other choices are compared with.',
          'Those chips are spent whatever you do next, so they do not belong in this decision.',
          'Safety is not the measure. Folding can be the worst choice in chips and still feel safest.',
        ],
      },
      {
        kind: 'multipleChoice',
        id: 'ev-q4',
        prompt:
          'Your arithmetic said a call gained chips, and you lost the pot. What does that tell you about the call?',
        options: [
          'It was a mistake, since it lost',
          'That your equity estimate was too high',
          'It was correct, because you did the arithmetic',
          'Almost nothing on its own; a call that gains chips on average can lose most of the times you make it',
        ],
        correctIndex: 3,
        explanation:
          'One result says almost nothing about a decision. A call that needs a quarter and wins a third loses two times in three, and still gains chips on average. What you can review is the input: the price and the range you assumed.',
        optionNotes: [
          'This grades a decision by its result, which is a very costly habit.',
          'It might have been, but one loss is no evidence either way. Test the estimate against the range, not the river card.',
          'Arithmetic on weak assumptions can still be wrong, so this is too comfortable.',
          'Correct: one result says almost nothing. Review the inputs instead.',
        ],
      },
      {
        kind: 'multipleChoice',
        id: 'ev-q5',
        prompt: 'Your calculation shows that calling gains chips. What is worth doing before you act?',
        options: [
          'Work out the other options too, since call versus fold says nothing about raising',
          'Nothing; a positive result settles the decision',
          'Increase your equity estimate to be sure',
          'Check whether you have lost with this hand before',
        ],
        correctIndex: 0,
        explanation:
          'EV ranks only the options you work out. A call that gains chips can still be second best. Raising is a different decision: it can win the pot at once, which calling never does.',
        optionNotes: [
          'Correct: you compared two options out of three.',
          'It settles the comparison you made, not the whole decision.',
          'Changing an estimate to support a conclusion turns the method upside down.',
          'Past hands with these cards do not matter; the deck has no memory.',
        ],
      },
    ],
    reviewAdvice:
      'Two ideas do most of the work: folding is zero, and a decision is graded on its inputs, not its result. If a negative answer felt strange, stay with it: a call can lose chips on average and still win the pot sometimes.',
  },
  {
    id: 'quiz-fold-equity',
    title: 'Betting for two reasons',
    topic: 'fold-equity-and-bluffing',
    lessonId: 'fold-equity',
    questions: [
      {
        kind: 'multipleChoice',
        id: 'fold-equity-q1',
        prompt: 'What makes betting a semi-bluff different from calling with the same drawing hand?',
        options: [
          'The bet builds a bigger pot for when you hit',
          'The bet gives you better odds on your draw',
          'The bet tells you where you stand',
          'The bet can win immediately when they fold, and can still win at showdown when they call',
        ],
        correctIndex: 3,
        explanation:
          'Calling has one way to win: the better hand at the end. Betting has two, and they add together. That is why the same hand at the same price can be a poor call and a good bet.',
        optionNotes: [
          'A bigger pot is real, but it cuts both ways: you put more in to build it.',
          'Betting does not change the odds on your draw. The deck does not care what you bet.',
          'Information from a bet is costly and often false, so it is a weak reason on its own.',
          'Correct: folds now plus equity later, which calling can never collect.',
        ],
      },
      {
        kind: 'numeric',
        id: 'fold-equity-q2',
        prompt:
          'The pot is 100 and you bet 50. Assume your opponent folds 50 times in 100, and that when they call, you win the pot 30 times in 100. Counting only chips won or lost from now on, what is the expected value of the bet in chips?',
        calculation: {
          kind: 'foldEquity',
          pot: 100,
          betSize: 50,
          foldProbability: 0.5,
          equityWhenCalled: 0.3,
        },
        field: 'ev',
        unit: 'chips',
        tolerance: 6,
        explanation:
          'When they fold, you take the pot. When they call, you win the pot plus their call, or you lose your bet. Weight each branch by how often it happens, and remember that the model ignores later streets.',
      },
      {
        kind: 'numeric',
        id: 'fold-equity-q3',
        prompt:
          'Identical spot and identical cards, but your opponent is far more stubborn. Assume they now fold only 20 times in 100, with your equity when called unchanged. What is the expected value of the same bet in chips?',
        calculation: {
          kind: 'foldEquity',
          pot: 100,
          betSize: 50,
          foldProbability: 0.2,
          equityWhenCalled: 0.3,
        },
        field: 'ev',
        unit: 'chips',
        tolerance: 6,
        explanation:
          'Only a guess about a person changed. Compare this answer with the last one, then ask which fold rate you could defend at the table. That guess, not the arithmetic, is where the doubt lies.',
      },
      {
        kind: 'multipleChoice',
        id: 'fold-equity-q4',
        prompt:
          'You increase your bet size with a pure bluff. What happens to how often the bluff needs to work?',
        options: [
          'It needs to work less often, because the bet is scarier',
          'It needs to work more often, because you are risking more to win the same pot',
          'It is unchanged, because the pot is unchanged',
          'It depends only on your opponent',
        ],
        correctIndex: 1,
        explanation:
          'The break-even fold rate is your bet divided by the pot plus your bet. A bigger bet raises that fraction, so the bluff must work more often. It may also get more folds, but it needs them.',
        optionNotes: [
          'Bigger bets may get more folds, but they also need more folds.',
          'Correct: risking more for the same pot raises how often the bluff must work.',
          'The pot is the same, which is exactly why risking more changes what you need.',
          'Your opponent decides how often they fold; the arithmetic decides how often they need to.',
        ],
      },
      {
        kind: 'multipleChoice',
        id: 'fold-equity-q5',
        prompt: 'Which input in a fold-equity calculation deserves the most scepticism?',
        options: [
          'The size of the pot',
          'The size of your bet',
          'How often your opponent folds',
          'The arithmetic of the formula',
        ],
        correctIndex: 2,
        explanation:
          'The pot is a fact, and your bet is your choice. Your equity when called is an estimate about cards. The fold rate is a guess about a person, so work the decision out with a low and a high guess.',
        optionNotes: [
          'The pot is countable and not in dispute.',
          'Your bet is whatever you decide to make it.',
          'Correct: it is a guess about a human being, and it usually carries the whole conclusion.',
          'The arithmetic is the most reliable part; the inputs are where the risk is.',
        ],
      },
    ],
    reviewAdvice:
      'The two number questions are the point: same cards, same size, a different guess about a person. State the fold rate you assume, and check whether your play survives if you are wrong.',
  },
  {
    id: 'quiz-stack-to-pot-ratio',
    title: 'Depth changes the hand',
    topic: 'bet-sizing-and-spr',
    lessonId: 'stack-to-pot-ratio',
    questions: [
      {
        kind: 'multipleChoice',
        id: 'spr-q1',
        prompt:
          'You have 500 left and your opponent has 120 left. Which figure belongs in the stack-to-pot ratio?',
        options: ['500', '620', '120', 'The average of the two'],
        correctIndex: 2,
        explanation:
          'The effective stack is the smaller of the two, because no one can win or lose more than the shorter stack holds. Your extra chips are not in play in this hand.',
        optionNotes: [
          'Your own stack counts only up to what your opponent can match.',
          'The total of both stacks is never at risk; each of you can lose only what you have.',
          'Correct: the smaller stack is the effective one, the most that can change hands.',
          'Averaging has no basis. The smaller number is the limit.',
        ],
      },
      {
        kind: 'numeric',
        id: 'spr-q2',
        prompt:
          'You reach the flop with a pot of 20, and the shorter of the two stacks has 60 left. What is the stack-to-pot ratio?',
        calculation: {
          kind: 'spr',
          effectiveStack: 60,
          pot: 20,
        },
        field: 'spr',
        unit: 'ratio',
        tolerance: 0.2,
        explanation:
          'Divide what is left by what is in the pot. Then turn it into pot-sized bets: how many fit in what is left? That tells you how many real decisions remain.',
      },
      {
        kind: 'numeric',
        id: 'spr-q3',
        prompt:
          'Same flop and the same pot of 20, but this time the shorter stack has 260 left. What is the stack-to-pot ratio now?',
        calculation: {
          kind: 'spr',
          effectiveStack: 260,
          pot: 20,
        },
        field: 'spr',
        unit: 'ratio',
        tolerance: 0.5,
        explanation:
          'Compare with the last answer, then ask what changes for a hand like top pair. The cards and the board are the same; what differs is how many streets of betting it must survive. That is why stack depth belongs in any claim about hand strength.',
      },
      {
        kind: 'multipleChoice',
        id: 'spr-q4',
        prompt:
          'Assuming the stacks can realistically all go in, which type of hand gains the most as the stack-to-pot ratio rises?',
        options: [
          'Top pair with a weak kicker',
          'Hands that are already the best hand on the flop',
          'Any two high cards',
          'A hand that rarely makes something, but makes something enormous when it does',
        ],
        correctIndex: 3,
        explanation:
          'Deep stacks make a big payoff possible. A hand with big implied odds loses small often and wins large now and then, so it needs that payoff. If the stacks will never go in, those implied odds are imaginary.',
        optionNotes: [
          'It gets worse as depth rises: it must survive more streets against better versions of itself.',
          'Being best on the flop is worth most when the hand is nearly over, which is a low ratio.',
          'High cards that do not connect often make second-best hands, which deep stacks punish.',
          'Correct: a big payoff needs chips left to be paid from.',
        ],
      },
      {
        kind: 'multipleChoice',
        id: 'spr-q5',
        prompt: 'What mainly determines the stack-to-pot ratio you will play the flop with?',
        options: [
          'How large the preflop pot became relative to the stacks, which comes from raise sizes and the number of callers',
          'The board texture',
          'Who has position',
          'Whether anyone has a made hand',
        ],
        correctIndex: 0,
        explanation:
          'The ratio is arithmetic on the preflop pot and the stacks left, so preflop raise sizes and the number of callers decide it. Raise more and you choose a simpler, more committed game after the flop. Keep the pot small and you keep more decisions for later.',
        optionNotes: [
          'Correct: the preflop pot against the stacks, which you influence directly.',
          'Texture changes what your hand is worth on the flop, not how many chips are left.',
          'Position changes how you use the ratio, not what it is.',
          'Whether anyone has a pair or better has nothing to do with chips left versus chips in the pot.',
        ],
      },
    ],
    reviewAdvice:
      'Turn the ratio into pot-sized bets: a ratio of 1 is one bet, 4 is two, and 13 is three, one per street. That tells you how the hand will feel before it happens.',
  },
  {
    id: 'quiz-sample-size-and-risk-of-ruin',
    title: 'Samples, bankrolls and buffers',
    topic: 'variance-and-bankroll',
    lessonId: 'sample-size-and-risk-of-ruin',
    questions: [
      {
        kind: 'multipleChoice',
        id: 'ror-q1',
        prompt:
          'You want to halve the uncertainty around your measured win rate. Roughly how many more hands does that take?',
        options: ['Twice as many', 'Ten times as many', 'Four times as many', 'It cannot be reduced'],
        correctIndex: 2,
        explanation:
          "Uncertainty shrinks with the square root of the sample. Halving it takes four times the hands, and dividing it by ten takes a hundred times as many. That is why 'am I a winning player?' so often gets the answer 'not enough hands yet'.",
        optionNotes: [
          'Twice the hands reduces uncertainty by a factor of about 1.4, not 2.',
          'Ten times the hands divides uncertainty by a bit over three: more than halving, and far more costly.',
          'Correct: the square root means halving the uncertainty costs four times the sample.',
          'It does shrink, just slowly, which is a different problem from impossible.',
        ],
      },
      {
        kind: 'numeric',
        id: 'ror-q2',
        prompt:
          "Use the lesson's risk-of-ruin model, and its calculator if the maths is awkward. The win rate is 3 big blinds per 100 hands and the standard deviation is 90 big blinds per 100 hands. The bankroll is 1000 big blinds, and you never change the blinds you play. What is the chance of losing it all?",
        calculation: {
          kind: 'riskOfRuin',
          bankrollBb: 1000,
          winRateBbPer100: 3,
          standardDeviationBbPer100: 90,
        },
        field: 'probability',
        unit: 'percent',
        tolerance: 5,
        explanation:
          'The model puts twice the win rate times the bankroll, over the squared standard deviation, into a negative exponent. Guess first whether this bankroll sounds safe, then see what the model says. Fat tails and tilt make the real risk higher than the figure, while moving down to smaller blinds and playing a finite stretch make it lower.',
      },
      {
        kind: 'numeric',
        id: 'ror-q3',
        prompt:
          'Same edge and same standard deviation, but three times the bankroll: 3000 big blinds. What is the chance of ruin now?',
        calculation: {
          kind: 'riskOfRuin',
          bankrollBb: 3000,
          winRateBbPer100: 3,
          standardDeviationBbPer100: 90,
        },
        field: 'probability',
        unit: 'percent',
        tolerance: 3,
        explanation:
          'Bankroll sits in the exponent, so tripling it does not divide the risk by three - it does something considerably more dramatic. Compare with your previous answer. Tripling the win rate instead would have produced exactly the same figure, because bankroll and win rate enter the exponent in precisely the same way.',
      },
      {
        kind: 'multipleChoice',
        id: 'ror-q4',
        prompt:
          'In the risk-of-ruin formula, doubling which quantity changes the exponent by the largest factor, with the other two held fixed?',
        options: ['The bankroll', 'The win rate', 'The standard deviation', 'All three have equal effect'],
        correctIndex: 2,
        explanation:
          'Bankroll and win rate both multiply the exponent directly, so doubling either has the same effect and both reduce risk. The standard deviation appears squared, so doubling it changes the exponent by a factor of four - and in the harmful direction. So a game with smaller swings can do more for survival than a better edge.',
        optionNotes: [
          "Doubling the bankroll doubles the exponent's magnitude in the helpful direction, which is powerful but not the largest factor here.",
          'Doubling the win rate does exactly what doubling the bankroll does, no more.',
          'Correct: the standard deviation is squared, so it moves the exponent by a factor of four.',
          'They are not equal, and that is the most useful fact in the formula.',
        ],
      },
      {
        kind: 'multipleChoice',
        id: 'ror-q5',
        prompt: 'Which statement about the risk-of-ruin model is honest?',
        options: [
          'It gives the probability that you will lose your whole bankroll',
          'It applies only to tournaments',
          'It proves that bankroll management is unnecessary with a big enough edge',
          'It gives a probability under strong assumptions, which do not all push the real risk the same way',
        ],
        correctIndex: 3,
        explanation:
          "The model's value is in its shape rather than its decimals. Risk falls exponentially with bankroll and edge, and rises with the standard deviation, which enters the exponent squared. Its assumptions pull both ways: fat tails and tilt make the real risk higher. Moving down when the bankroll shrinks and playing a finite stretch make it lower. So use the output to compare scenarios, not as a forecast about you.",
        optionNotes: [
          'It gives a probability inside a model, a narrower and more useful claim.',
          'The same arithmetic fits any repeated bet with an edge and a spread, with cards or without.',
          'The formula says the opposite: the bankroll is a lever, and often the easiest one to pull.',
          'Correct: strong assumptions, and they do not all err in the same direction.',
        ],
      },
    ],
    reviewAdvice:
      'Run the two number questions as a pair, and look at how much the answers differ. Two facts carry this lesson: uncertainty shrinks with the square root of the hands, and the standard deviation is squared in the exponent. Nothing here involves money. It is a model of how edges and swings interact, and it fits many decisions that have nothing to do with cards.',
  },
];

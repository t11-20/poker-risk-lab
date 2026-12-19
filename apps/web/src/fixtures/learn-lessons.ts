/**
 * The lessons with a body, chosen so that between them they exercise every `LessonBlock` variant and
 * every `LiveCalculation` kind in the contract, plus `tournament-chips-and-icm`, whose title has the
 * longest word, so `test:layout` measures the finish button at its widest. The rest appear only in the index.
 *
 * ONE BLOCK IS NOT FROM THE CONTENT PACKAGE: the `scenarioLink` at the end of `counting-outs`, pointing
 * at a real scenario id, so `LessonBlockRenderer`'s branch for that variant is reviewable.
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
    estimatedMinutes: 8,
    prerequisites: [],
    blocks: [
      {
        kind: 'prose',
        text: "Every hand of No-Limit Hold'em runs in the same order. Learn that order first, because every decision in this lab happens inside it.",
      },
      {
        kind: 'prose',
        text: "One seat holds a marker called the button: the dealer's seat. After every hand it moves one seat to the left. Bets are made in units, also called chips: free play counters with no value, used to size bets.",
      },
      {
        kind: 'heading',
        text: 'The order of a hand',
      },
      {
        kind: 'list',
        ordered: true,
        items: [
          'Post. Before any cards are dealt, the two players left of the button put in forced bets called blinds. The first posts the small blind, the next the larger big blind. With only two players this works differently, and the blinds lesson covers that separately.',
          'Deal. Each player gets two private cards, face down. Only you see yours.',
          'Preflop betting. This first round comes before any shared card. The player left of the big blind acts first, and the turn to act passes to the left.',
          'Flop. Three shared cards, also called community cards, are dealt face up in the middle. The second betting round starts with the first player still in to the left of the button.',
          'Turn. A fourth shared card, then the third betting round, in the same order.',
          'River. A fifth and last shared card, then the fourth and last betting round.',
          'Showdown. If two or more players are still in, they compare hands. The best five-card hand wins the pot: all the units bet so far.',
        ],
      },
      {
        kind: 'callout',
        tone: 'insight',
        title: 'Two private cards, five shared cards',
        text: 'Your hand is the best five cards from your two and the five shared ones. Each stage of the hand with its betting round is a street: preflop, flop, turn and river. Some games also take an ante, an amount every player must put in before the deal.',
      },
      {
        kind: 'heading',
        text: 'What ends a betting round',
      },
      {
        kind: 'list',
        items: [
          'Everyone still able to act has had a turn and matched the largest bet, or everyone checked. A player who is all-in, with no units left to bet, is not waited on.',
          'Everyone else folded. The last player wins the pot at once and never has to show their cards.',
          'At most one player still in has units left, so nobody can bet against anyone. The remaining cards are dealt with no more betting.',
        ],
      },
      {
        kind: 'heading',
        text: 'Most pots never reach a showdown',
      },
      {
        kind: 'prose',
        text: 'Most pots end before a showdown: everyone else folds and the last player left wins. So winning a pot and holding the best hand are different things. That gap is where fold equity comes from: what a bet gains because opponents may fold.',
      },
      {
        kind: 'callout',
        tone: 'misconception',
        title: '"You need the best hand to win"',
        text: 'You need the best hand to win a showdown. To win a pot, you only need to be the last player who has not folded.',
      },
      {
        kind: 'heading',
        text: 'One hand tells you almost nothing',
      },
      {
        kind: 'prose',
        text: 'Before the flop, five shared cards are still to come, so even a hand that is well ahead can lose. That is why this lab judges your decisions, not your results. Losing a hand does not mean you played it badly.',
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'equity',
          heroCards: 'AhKs',
          opponents: ['7c7d'],
        },
        caption:
          'Ace-king against a pair of sevens, with all five shared cards to come. Ask the app how often each hand wins. Neither is close to certain, so one hand cannot show who played better.',
      },
      {
        kind: 'heading',
        text: 'The seats rotate',
      },
      {
        kind: 'prose',
        text: 'The blinds move with the button, so nobody pays them for ever. Over a full turn of the table, everyone pays the same blinds and plays from every seat.',
      },
      {
        kind: 'prose',
        text: 'On your turn the app shows which actions are legal and the limits on each. If an action you expected is missing, a rule explains why, and the next lesson covers most of them.',
      },
    ],
    keyTakeaways: [
      'Every hand runs the same way: blinds, two private cards, then four betting rounds around the flop, turn and river.',
      'Your hand is the best five cards from your two and the five shared cards.',
      'A betting round ends when the bets are matched, when one player is left, or when nobody can bet.',
      'Most pots are won because everyone else folded, not at a showdown.',
      'One result says little about a decision, because so many cards are still to come when you make it.',
    ],
    quizId: 'quiz-hand-flow',
    glossaryTerms: [
      'street',
      'blinds',
      'ante',
      'button',
      'showdown',
      'all-in',
      'pot',
      'units',
      'fold-equity',
      'preflop',
      'flop',
      'turn',
      'river',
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
    estimatedMinutes: 12,
    prerequisites: ['reading-the-board'],
    blocks: [
      {
        kind: 'prose',
        text: 'An out is an unseen card that would give you the winning hand. Many players count every card that improves their hand instead. Those are different counts, and the gap between them is where units are lost.',
      },
      {
        kind: 'heading',
        text: 'Counting, carefully',
      },
      {
        kind: 'prose',
        text: "Start from what you cannot see. After the flop you know five cards: your two and the three on the board. Every other card is unseen, including the ones in your opponents' hands.",
      },
      {
        kind: 'prose',
        text: 'Count those as possible too, because you do not know what they hold. Then list the unseen cards that would make you the winner, and be strict about it.',
      },
      {
        kind: 'callout',
        tone: 'misconception',
        title: '"Four to a flush, so every card of my suit is an out"',
        text: 'Only if that card makes you the winner. A card that improves you to a hand that still loses is not an out. It is the costliest card in the deck, because you keep paying with the losing hand it gives you.',
      },
      {
        kind: 'heading',
        text: 'Clean, dirty and imaginary',
      },
      {
        kind: 'list',
        items: [
          'A clean out makes you the winner and keeps you there. A price comparison built on clean outs is honest.',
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
        text: 'You hold the ten of hearts and the nine of clubs. The flop is the queen, the seven and the deuce of hearts. You have four hearts, so one more heart makes you a flush.',
      },
      {
        kind: 'prose',
        text: 'Now suppose your opponent holds the ace of hearts and the king of clubs. They have four hearts too. Any heart that makes your flush makes them a higher one.',
      },
      {
        kind: 'list',
        items: [
          'No heart is an out. You make your flush and lose with it.',
          'A ten or a nine pairs you and puts you in front. The nine of hearts is the exception, because it also makes their flush.',
          'Even those cards are dirty outs: with a card still to come, your opponent can catch up.',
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
        caption:
          'Ask the app to sort this draw into clean and dirty outs against that exact hand. The cards you would count first cannot win. The cards that can win are not part of the flush draw at all.',
      },
      {
        kind: 'heading',
        text: 'The subtler case, which is the common one',
      },
      {
        kind: 'prose',
        text: 'Most spots are milder, and easier to get wrong. You hold the ten and nine of hearts. The flop is the king of spades, the queen of hearts and the four of hearts.',
      },
      {
        kind: 'prose',
        text: 'Any heart makes you a flush and any jack makes you a straight. Now suppose your opponent holds the ace of hearts and the jack of clubs. Three things change:',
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
          'Ask the app to sort this draw into clean and dirty outs against that exact hand. Look at the gap between the two counts, and how much of it comes from one card in their hand.',
      },
      {
        kind: 'prose',
        text: 'Now change only who holds the top card of the suit.',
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
          'Four to a flush again, plus two cards higher than any on the board. This time you hold the ace of hearts, so no opponent can make a better flush. You already win more than half the time, so the app lists no outs at all.',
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
        text: 'Some cards help your opponent and not you. A card that completes their flush while you still have one pair is not neutral: it costs you.',
      },
      {
        kind: 'prose',
        text: 'At the table you rarely know their exact cards, so you think about their range: all the hands a player could hold here. Then every card is partly an out and partly a disaster, weighted by how often they hold each hand. Equity, how often your hand wins if all the cards are dealt, does that weighing for you.',
      },
      {
        kind: 'prose',
        text: 'Counting outs is the quick version you can do in your head; equity is what it approximates.',
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'Every out count hides an assumption',
        text: '"I have this many outs" means "against the hand I am assuming, these cards win". Change the assumed hand and the count changes, sometimes to nothing. Without a stated assumption, an out count is a guess wearing a number.',
      },
      {
        kind: 'heading',
        text: 'Two streets, one at a time',
      },
      {
        kind: 'prose',
        text: 'On the flop two cards are still to come, and it is tempting to merge both chances into one figure. But you may have to pay again on the turn before you see the river, and your opponent can improve on the same cards. The next lesson is about the shortcut that turns outs into a percentage, and about both of those problems.',
      },
      {
        kind: 'scenarioLink',
        scenarioId: 'fl-overcards-dirty-outs',
        prompt: 'Take the same distinction into a live spot: two overcards, only one of them clean.',
      },
    ],
    keyTakeaways: [
      'An out is an unseen card that makes you the winner, not just one that improves your hand.',
      'Clean outs keep you ahead; dirty outs put you ahead but can still lose; imaginary outs leave you behind.',
      "Count from the unseen cards, including the ones in your opponents' hands.",
      'Every out count assumes a hand for your opponent: say which, or the count means nothing.',
      'Holding the top card of your suit removes the hit-and-lose outcome; that card is a blocker.',
      'Count the cards that help your opponent too, and use equity once a spot stops being simple.',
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
    estimatedMinutes: 10,
    prerequisites: ['counting-outs'],
    blocks: [
      {
        kind: 'prose',
        text: 'The rule of 2 and 4 turns a count of outs into a rough chance of hitting, fast enough to use on your turn. It is very useful, and often used past the point where it is honest. So learn what it estimates, and which way it is wrong.',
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
          'Each unseen card is roughly one in fifty, so each out is worth about two percentage points per card to come. Two cards give roughly twice the chance of one.',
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
          'The same draw with two cards to come. This time the shortcut sits a little above the exact figure, where with one card it sat a little below. Rounding to fifty pulls one way, and counting hits on both cards twice pulls the other.',
      },
      {
        kind: 'heading',
        text: 'Where it is least accurate',
      },
      {
        kind: 'list',
        items: [
          'With many outs. Counting hits on both cards twice makes the four-times estimate run well ahead of the truth, and more outs make it worse.',
          'With one card to come it is slightly low. Fewer than fifty cards are unseen, so each out is worth a bit more than two points.',
          'When the second card is not free. The four-times figure is your chance of hitting by the river, which you collect only if you see the river. Facing a flop bet with more betting to come, compare the price with the one-card figure.',
          'When your outs are dirty. The shortcut gives the chance of a card arriving, and arriving is not winning.',
          'When your opponent can improve too. Hitting on the turn does not settle the hand if they can still catch up on the river.',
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
          'A large combined draw, one drawing to two better hands at once, is where the shortcut is at its worst. Compare the estimate with the exact figure. This is where the rule of 4 most flatters a bad call.',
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
          "A flush draw against top pair, a pair made with the board's highest card. Ask the app for the exact equity and hold it next to the rule of 4 for a flush draw. The exact figure is a little higher, partly from chances the out count never lists, such as the turn and river pairing both your cards.",
      },
      {
        kind: 'prose',
        text: 'That is the honest way to learn a shortcut: use it, check it, and learn the size and direction of its error. Do that a dozen times and you will know when not to trust it.',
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
        kind: 'callout',
        tone: 'insight',
        title: 'Know which way it is wrong',
        text: 'Every number in this lab is a model, so know which way it is wrong. The rule of 4 runs high with many outs or when more betting is coming. The rule of 2 runs slightly low.',
      },
    ],
    keyTakeaways: [
      'Multiply your outs by two with one card to come and by four with two, for a fast chance of hitting.',
      'It works because each unseen card is roughly one in fifty.',
      'With one card the estimate is slightly low; with many outs and two cards it runs high.',
      'The four-times figure assumes you see both cards for free, so with more betting to come use the one-card figure.',
      "Hitting is not winning: the shortcut ignores dirty outs and your opponent's chance to catch up.",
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
    summary:
      'A bet turns the pot into a price, and break-even equity is that same price rewritten as the share of the time you need to end up with the pot.',
    topic: 'pot-odds-and-ev',
    difficulty: 'core',
    readingOrder: 8,
    estimatedMinutes: 10,
    prerequisites: ['betting-actions', 'counting-outs'],
    blocks: [
      {
        kind: 'prose',
        text: 'Every bet you face is a price. Someone has put units in the middle and told you what it costs to keep playing. Before you think about your cards at all, you can work out exactly what that price asks of you, because it is arithmetic on chips you can see. This is the one part of a poker decision with no guesswork in it, which is why it is the right place to start.',
      },
      {
        kind: 'heading',
        text: 'Two ways to write the same price',
      },
      {
        kind: 'prose',
        text: "The price can be written as a ratio or as a share. The ratio answers 'how much can I win compared with what I have to put in'. The share answers 'how often do I need to end up with this pot for calling to be no worse than folding'. They are one fact in two costumes. The ratio is easier to say out loud; the share is easier to compare against an equity estimate, which is what you actually want to do with it.",
      },
      {
        kind: 'formula',
        expression: 'pot odds as a ratio = (units in the pot, including their bet) : (units you must call)',
        explanation:
          "Read it as 'the pot is laying me X to one'. Notice that your cards appear nowhere in it. This is a statement about chips, not about your hand.",
      },
      {
        kind: 'formula',
        expression: 'break-even equity = call / (pot including their bet + call)',
        explanation:
          'If you call, you either take the whole middle - their bet, everything from earlier streets, and your own call coming back to you - or you lose the call. Calling breaks even when equity x (pot + call) = call, and solving for equity gives this fraction. It is the smallest share of the time you can end up with the pot without losing units by calling instead of folding.',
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
          'A pot-sized bet on the river: there were 60 in the middle, your opponent made it 60 more, so the pot stands at 120 and calling costs 60.',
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
          'A half-pot bet in the same spot: 60 in the middle, they bet 30, so the pot stands at 90 and calling costs 30.',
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
          'An overbet: 60 in the middle, they bet 120, so the pot stands at 180 and calling costs 120.',
      },
      {
        kind: 'prose',
        text: 'Look at what changed across those three calculators, and what did not. Your cards did not change. The board did not change. Only the size of the bet relative to the pot changed, and with it the share of the time you need to end up with the pot. That relationship is the entire mechanism by which bet sizing works: a size is a demand, and the bettor gets to choose how large a demand to make.',
      },
      {
        kind: 'callout',
        tone: 'insight',
        title: 'The price is only half of the comparison',
        text: 'Pot odds tell you what the pot demands. They cannot tell you whether you can supply it. The other half is equity, the share of the time you end up with the pot, and that depends entirely on what you assume your opponent can hold. Change the assumed range and the equity changes with it, so every comparison you make carries that assumption inside it whether you say so or not.',
      },
      {
        kind: 'heading',
        text: 'Putting the two halves together',
      },
      {
        kind: 'list',
        ordered: true,
        items: [
          'Work out the price from the chips. What share does the pot demand? This part is exact.',
          'Estimate your equity against a range you can actually defend, rather than against the single hand you fear or the single hand you hope for.',
          'Compare the two. If your estimated equity is above what the price demands, then under those assumptions calling gains units compared with folding.',
          "Say the assumption out loud. 'If they bet this way with every flush draw and every top pair' is a claim you can be wrong about, and the arithmetic inherits your error without complaint.",
        ],
      },
      {
        kind: 'callout',
        tone: 'misconception',
        title: "'I have a draw, so I have to call'",
        text: "A draw is not a licence. The price can be higher than the draw can pay, and no amount of wanting the card changes the fraction. The opposite error is just as common and less discussed: folding a hand whose equity comfortably clears a cheap price because the hand 'feels weak'. The arithmetic has no opinion about how your hand feels.",
      },
      {
        kind: 'heading',
        text: 'What the price leaves out',
      },
      {
        kind: 'prose',
        text: 'Break-even equity compares calling with folding, for the units on the table right now, assuming the hand stops after this call. Real hands have more streets and more options than that, so treat the comparison as a floor to reason from rather than a verdict.',
      },
      {
        kind: 'list',
        items: [
          'Implied odds: units you may win on later streets if you get there. These make a call better than the immediate price suggests, but only to the extent those units are genuinely likely to arrive - against an opponent who shuts down when the scary card lands, they may not.',
          'Reverse implied odds: hands that improve into second best. Making your draw and still losing is the most expensive way to be right about your outs.',
          'Raising: the comparison above was call against fold. Sometimes a raise beats both, and pot odds will never tell you so, because a raise changes the price instead of paying it.',
          'Extra players: each additional caller changes both the price and what you have to beat, usually in opposite directions.',
          'Position: the same equity is easier to convert into units when you act last, which is a real effect that no pot-odds fraction contains.',
        ],
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'Numbers borrow their confidence from their assumptions',
        text: 'A break-even figure is exact arithmetic on units you can count. An equity figure is an estimate against a range you guessed at. Reporting the second with the precision of the first is the most common way an honest calculation turns into a misleading one. Whenever this app shows you an equity number, it shows you the range it used beside it, for exactly this reason.',
      },
    ],
    keyTakeaways: [
      'A bet turns the pot into a price, and that price can be read either as a ratio or as the share of the time you need to end up with the pot.',
      'Break-even equity is the call divided by the pot after your call, because your own call is part of what you take down when you win.',
      'Larger bets relative to the pot demand a larger share, and smaller bets demand less, which is why sizing is a lever rather than a habit.',
      'The price is exact; your equity is an estimate that depends on the range you assume, so state the assumption whenever you state the conclusion.',
      'Pot odds compare calling with folding only. Implied odds, reverse implied odds, raising, extra players and position all sit outside the fraction.',
    ],
    quizId: 'quiz-pot-odds',
    glossaryTerms: ['pot-odds', 'break-even-equity', 'equity', 'implied-odds', 'reverse-implied-odds'],
  },
  {
    id: 'expected-value',
    title: 'Expected value: what a decision is worth',
    summary:
      'EV is the average result of a decision repeated for ever, computed per decision rather than per hand, which is why a hand that is losing can still be a call worth making.',
    topic: 'pot-odds-and-ev',
    difficulty: 'core',
    readingOrder: 9,
    estimatedMinutes: 11,
    prerequisites: ['pot-odds'],
    blocks: [
      {
        kind: 'prose',
        text: 'Expected value is the average result of a decision, if you could make that same decision under the same conditions over and over again. It is not a prediction about this hand. It is a way of ranking the options in front of you by what they gain on average, so that you can choose between them for a reason instead of by feel.',
      },
      {
        kind: 'heading',
        text: 'How it is computed',
      },
      {
        kind: 'formula',
        expression: 'EV = sum over outcomes of (how often that outcome happens x units won or lost in it)',
        explanation:
          'That is the whole definition, and it is not specific to poker. Every outcome, weighted by its frequency. The difficulty in poker is never the sum; it is knowing the frequencies.',
      },
      {
        kind: 'formula',
        expression: 'EV of calling = equity x (pot + call) - call',
        explanation:
          'Equivalently, equity x pot - (1 - equity) x call: you win the middle plus your own call when you get there, and you lose the call when you do not. Set this to zero and you recover break-even equity from the previous lesson, which is a good sign - the two ideas are the same arithmetic asked in different directions.',
      },
      {
        kind: 'heading',
        text: 'Zero has to mean something',
      },
      {
        kind: 'prose',
        text: 'Every EV is a comparison, so it needs a baseline, and folding is the natural zero. The units already in the middle are not yours: you neither win nor lose them by folding. Units you put in on earlier streets are in the same position. They belong to the pot now, and no decision you make can bring them back to you except by winning the pot outright.',
      },
      {
        kind: 'callout',
        tone: 'misconception',
        title: "'I have already put a third of my stack in, so I am committed'",
        text: 'This reverses the logic. Past investment cannot obligate a future call, because the past units are gone either way. What past investment does do is change the price: a bigger pot lowers the share you need, which sometimes makes continuing correct for a reason that has nothing to do with commitment. Same conclusion occasionally, completely different reasoning - and the reasoning is the part that transfers to the next hand.',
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
          'The pot stands at 120 including their bet, calling costs 40, and we are assuming that against the range we have put them on we end up with the pot 40 times in 100. The equity here is an assumption, stated so you can argue with it.',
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
          'A smaller pot, a bigger bet relative to it, and a hand that gets there only 20 times in 100. The sign of the answer is the point of this one.',
      },
      {
        kind: 'heading',
        text: 'Why a hand that is behind can be a call worth making',
      },
      {
        kind: 'prose',
        text: "Being behind and having a profitable call are not in conflict, because they answer different questions. 'Behind' describes who would win if the hand stopped this instant. The call describes whether a price is worth paying. If the pot is asking for roughly a quarter and your hand delivers roughly a third, then calling gains units even though the hand loses far more often than it wins. You will lose most of those pots and still be glad you called all of them.",
      },
      {
        kind: 'prose',
        text: "This is the single most useful thing EV does for you: it separates 'am I winning right now' from 'is this a good decision'. Most of the frustration people feel at a poker table comes from having only the first question available.",
      },
      {
        kind: 'callout',
        tone: 'insight',
        title: 'EV is per decision, not per hand',
        text: 'A hand is a chain of decisions, and they are scored separately. You can play the flop well and the river badly, or reach an excellent spot and hand the units straight back. Reviewing a hand means grading each decision against the information you had at the time, in the order you had it. Grading the hand by how it finished mixes together decisions you made and cards you did not choose.',
      },
      {
        kind: 'heading',
        text: 'What EV is not',
      },
      {
        kind: 'list',
        items: [
          'It is not a promise. A call that gains units on average can lose ten times in a row without anything being wrong with the calculation.',
          'It is not exact. The pot and the bet are exact; the equity is an estimate against an assumed range, and the EV inherits every bit of that uncertainty.',
          'It is not a ranking of your options unless you compute all of them. Comparing call with fold tells you nothing whatsoever about raise.',
          'It is not a measure of how well you played, once the result arrives. Results are the noisiest evidence available to you, which is the subject of the variance lesson.',
          'It is not a moral judgement. A decision with lower EV that you understand is often worth more to you than a higher-EV one you copied.',
        ],
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'The units here are counters, nothing more',
        text: 'In this lab chips are free, resettable and worth nothing at all: they cannot be bought, transferred or redeemed. That is precisely why it is a good place to practise a decision rule. You can be wrong at no cost and repeat the same spot until the reasoning is yours, which is not available anywhere the stakes are real.',
      },
    ],
    keyTakeaways: [
      'EV is the average result of a decision over many repetitions, weighting every outcome by how often it happens.',
      'Folding is the zero point, because units already in the pot are not yours and cannot be lost by folding.',
      'Setting the EV of a call to zero gives back break-even equity, so pot odds and EV are one idea approached from two directions.',
      'A hand that is behind can still be a call that gains units, because the question is whether your equity clears the price, not whether you are ahead.',
      'EV grades decisions, not results, and it is only as reliable as the range assumption used to estimate equity.',
    ],
    quizId: 'quiz-expected-value',
    glossaryTerms: ['expected-value', 'break-even-equity', 'equity', 'pot-odds', 'variance'],
  },
  {
    id: 'fold-equity',
    title: 'Fold equity: a bet that can win twice',
    summary:
      'Betting can profit two different ways - they fold now, or you improve later - and a semi-bluff is the hand that collects from both at once.',
    topic: 'fold-equity-and-bluffing',
    difficulty: 'core',
    readingOrder: 11,
    estimatedMinutes: 11,
    prerequisites: ['pot-odds', 'expected-value'],
    blocks: [
      {
        kind: 'prose',
        text: 'When you call, there is exactly one way to win: hold the better hand at the end. When you bet, there are two. Your opponent can fold, and you take the pot with no showdown at all; or they can call, and you can still get there. Fold equity is the name for the first of those paths, and adding it to the second is what makes betting a genuinely different action rather than a louder call.',
      },
      {
        kind: 'formula',
        expression: 'EV of betting = f x pot + (1 - f) x [e x (pot + bet) - (1 - e) x bet]',
        explanation:
          'Here f is how often they fold and e is your equity when they do not. The first term is the pot you collect when they give up. The second is the showdown you have bought, weighted by how often you have to play it. The formula assumes the hand ends after this bet, which keeps it readable at the cost of ignoring later streets.',
      },
      {
        kind: 'heading',
        text: 'Two consequences worth more than the formula',
      },
      {
        kind: 'list',
        items: [
          'A hand with no chance of improving can still be a profitable bet, if it folds them out often enough. That is a pure bluff, and its break-even point is a fold frequency rather than an equity.',
          'A hand with a draw collects from both terms at once. That is a semi-bluff, and it is why the very same hand at the very same price can be a poor call and a good bet.',
        ],
      },
      {
        kind: 'callout',
        tone: 'insight',
        title: 'The same hand, two different questions',
        text: "Calling asks 'is my equity above the price?'. Betting asks 'do the folds I win plus the showdowns I win add up to more than the units I am risking?'. A flush draw facing a large bet can fail the first test and pass the second, because betting collects pots that calling can never collect. Noticing that the two questions are different is most of the skill here.",
      },
      {
        kind: 'formula',
        expression: 'break-even fold frequency for a pure bluff = bet / (pot + bet)',
        explanation:
          'The same shape as break-even equity, with your bet in the place of their call. This quantity is usually called alpha. Bet larger and you need folds more often; bet smaller and you need them less often, though a fold still wins the same pot and smaller bets tend to get fewer of them. Its complement, the pot divided by pot plus bet, is how often the player facing the bet has to continue for your bluffs not to be free - the minimum defence frequency, which is a property of a whole strategy and not an instruction about any one hand.',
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
          'A semi-bluff: the pot is 100, you bet 50, we assume they fold half the time, and we assume that when they call you end up with the pot 30 times in 100.',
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
          'The identical bet with the identical cards, against a player who folds far less often. Nothing about your hand changed between these two calculators; only a claim about a person did.',
      },
      {
        kind: 'heading',
        text: 'The honest part: you are guessing about a human being',
      },
      {
        kind: 'prose',
        text: 'Look at what goes into that formula. The pot is a fact. Your bet size is your choice. Your equity when called is an estimate against an assumed range, which is uncertain but at least it is arithmetic. The fold frequency is something else entirely: a claim about how a particular person will react to a particular bet. You cannot look it up, and you will not measure it in an evening.',
      },
      {
        kind: 'prose',
        text: 'The habit that follows is to compute the decision twice, once with a pessimistic fold estimate and once with an optimistic one, and see whether the conclusion survives both. If it does, you have a bet. If it flips, you have learned something more useful than an answer: your play is a read rather than a calculation, and it is worth saying so out loud, to yourself, in those words.',
      },
      {
        kind: 'callout',
        tone: 'misconception',
        title: "'Bluffing is about nerve'",
        text: 'The chips have no way of knowing whether you were brave. A bet either has enough fold equity plus enough real equity to justify itself against the range that continues, or it does not. Choosing bluffs by mood produces the two classic errors in a matched pair: bluffing at the player who never folds, and never bluffing at the player who folds to everything.',
      },
      {
        kind: 'heading',
        text: 'Ask which hands fold, not how often',
      },
      {
        kind: 'prose',
        text: 'A fold percentage is a summary of something far more concrete: which of their holdings can pass, and which cannot. Working upwards from their holdings to a frequency is much more reliable than picking a percentage out of the air, and it keeps you honest about the board. A bet that only folds hands you were already beating has bought you very little. A bet that folds hands with real equity against you has bought you a great deal, even when it gets called some of the time.',
      },
      {
        kind: 'list',
        items: [
          'Board texture: the same size gets far more folds on a board that misses their range than on one that hits it, because folding is easy when nothing connects.',
          'Position: a bet from the seat that acts last is harder to continue against, since they must act first again on the next street with no new information.',
          'Number of opponents: every one of them has to fold, so fold equity shrinks quickly in a multiway pot even when each individual is fold-prone.',
          "Blockers: holding a card that would have made their strongest continuing hand removes some of those combinations, which nudges the same bet's fold frequency upwards.",
          'Your own story: sizes and lines that are consistent with a strong hand fold more often, but only against opponents who are actually watching. Against those who are not, story is decoration.',
        ],
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'Fold equity is not a licence either',
        text: 'The formula is happy to tell you that a bet is profitable given the fold frequency you fed it, and it has no way of knowing you were optimistic. If you find that every bet you consider is profitable, the estimate is doing the work rather than the situation, and the assumption is the thing to examine.',
      },
    ],
    keyTakeaways: [
      'A bet can profit two ways: folds now, and equity later. Calling only ever collects the second.',
      'A pure bluff breaks even at a fold frequency of bet divided by pot plus bet, so larger bluffs must work more often.',
      'A semi-bluff collects from both terms at once, which is why the same hand and price can favour betting while disfavouring calling.',
      'The fold frequency is a claim about a person, not a measurable constant, so test whether your conclusion survives both an optimistic and a pessimistic estimate.',
      'Board texture, position, the number of opponents and your blockers all move the real fold frequency, so reason from which hands can fold rather than from a percentage.',
    ],
    quizId: 'quiz-fold-equity',
    glossaryTerms: ['fold-equity', 'semi-bluff', 'bluff', 'alpha', 'minimum-defence-frequency'],
  },
  {
    id: 'stack-to-pot-ratio',
    title: 'Stack-to-pot ratio: why depth changes the hand',
    summary:
      'The same cards on the same board play completely differently depending on how much is behind relative to the pot, and preflop sizing is what chooses that ratio.',
    topic: 'bet-sizing-and-spr',
    difficulty: 'core',
    readingOrder: 13,
    estimatedMinutes: 10,
    prerequisites: ['bet-sizing'],
    blocks: [
      {
        kind: 'prose',
        text: 'Two players, the same two cards, the same flop, and the hand plays out in two entirely different ways. Most of the time the reason is not psychological. It is the ratio between the units left behind and the units already in the middle, because that ratio decides how many decisions are still to come and how large they can be.',
      },
      {
        kind: 'formula',
        expression: 'SPR = effective stack / pot',
        explanation:
          'Measured at the start of a street, usually the flop. The effective stack is the smaller of the two stacks in play, because neither player can win or lose more than the shorter one holds. In a multiway pot there is one SPR per opponent, and the shortest of them usually drives what happens.',
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'spr',
          effectiveStack: 20,
          pot: 20,
        },
        caption:
          'A raised and re-raised pot left 20 in the middle with only 20 behind. Count how many bets fit in what remains.',
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'spr',
          effectiveStack: 260,
          pot: 20,
        },
        caption:
          'A quietly played pot: the same 20 in the middle, but the shorter stack still has 260 behind.',
      },
      {
        kind: 'heading',
        text: 'Low ratio: commitment is nearly decided already',
      },
      {
        kind: 'prose',
        text: 'When only about a pot-sized bet remains, the hand has collapsed into a single question: are you continuing or not? There is no room for your opponent to apply pressure over three streets, no room for them to represent much, and no room for a draw to be paid off if it arrives. Top pair is enough hand for that single decision far more often than it would be with deep stacks, not because it beats more hands than usual, but because there is not enough left behind for it to matter that it beats fewer.',
      },
      {
        kind: 'prose',
        text: 'Draws suffer at a low ratio for the mirror-image reason. A draw pays a price now for a payoff later, and the payoff is capped by what is behind. When almost nothing is behind, the implied odds that justify chasing have nowhere to come from, and the draw is left relying on the immediate price alone.',
      },
      {
        kind: 'heading',
        text: 'High ratio: one pair is fragile',
      },
      {
        kind: 'prose',
        text: 'When many pot-sized bets remain, that same top pair has to survive three streets of betting from a range that includes plenty of hands beating it, and the units behind are exactly what makes that expensive. The chips behind are simultaneously the payoff a draw is chasing and the pressure a made hand must withstand. Hands whose value comes from occasionally making something enormous gain as the ratio rises. So does position, because more streets means more decisions made with information.',
      },
      {
        kind: 'callout',
        tone: 'insight',
        title: 'The same hand, two different jobs',
        text: "At a low ratio, top pair is a hand you are happy to commit with. At a high ratio, it is a hand you would like to win a medium pot with and avoid a huge one. Neither statement is about the cards. Both are about how much is behind, which is why naming a hand's strength without naming the stack depth is answering half the question.",
      },
      {
        kind: 'heading',
        text: 'You choose the ratio before the flop',
      },
      {
        kind: 'prose',
        text: 'SPR is not handed to you. It is the result of how large the preflop pot became relative to the stacks, and that is decided by raise sizes and by how many players came along. Raising more before the flop lowers the ratio and makes postflop decisions simpler and more mechanical. Keeping the pot small raises the ratio and leaves more decisions to be made, which is an advantage if you would rather be the one making them.',
      },
      {
        kind: 'prose',
        text: 'Neither choice is universally better, and anyone who tells you otherwise has skipped over the assumptions. Under the assumption that you would rather commit with a strong pair than navigate three streets, a lower ratio serves you. Under the assumption that you can out-decide your opponent on later streets, a higher one does. The point is that you get to pick which game you play, and you pick it before the flop.',
      },
      {
        kind: 'list',
        items: [
          'The effective stack is the smaller stack, so against a short stack you are in a low-ratio pot no matter how deep you are.',
          'A low ratio rewards hands that make a strong pair and punishes hands that need a lot behind to get paid.',
          'A high ratio rewards implied odds, position, and the willingness to fold a made hand when the story stops making sense.',
          'Every extra preflop caller shrinks the ratio, because the pot grows while the stacks do not.',
          'Antes and forced bets do the same thing more slowly, which is why the same chip count is deep in one blind level and short in another.',
        ],
      },
      {
        kind: 'callout',
        tone: 'misconception',
        title: "'Top pair is a strong hand'",
        text: 'It is a strong hand at some depths and a marginal one at others, and it is the same two cards in both cases. If you catch yourself ranking hands without reference to what is behind, you are ranking them for a game that does not exist.',
      },
    ],
    keyTakeaways: [
      'SPR is the effective stack divided by the pot, and the effective stack is always the smaller of the two.',
      'At a low ratio the hand becomes one commitment decision, which makes strong pairs comfortable and draws poorly paid.',
      'At a high ratio one pair must survive several streets of pressure, which favours implied odds, position and the ability to fold.',
      'Preflop raise sizing and the number of callers choose the ratio, so you are selecting which postflop game to play before you see the flop.',
      "A hand's strength cannot be stated without stating the stack depth it is being judged at.",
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
      'How many hands it takes before results mean anything, and how bankroll, edge and variance combine to decide whether a bad stretch ends the experiment.',
    topic: 'variance-and-bankroll',
    difficulty: 'advanced',
    readingOrder: 16,
    estimatedMinutes: 12,
    prerequisites: ['variance'],
    blocks: [
      {
        kind: 'prose',
        text: 'Two questions look separate and turn out to be one. How many hands before my results mean anything? And how large a buffer do I need so that a bad stretch does not end the experiment before the answer arrives? Both are settled by comparing the size of an edge with the size of the noise around it, and both answers are less comfortable than people expect.',
      },
      {
        kind: 'heading',
        text: "Why the honest answer is 'more hands than you think'",
      },
      {
        kind: 'formula',
        expression:
          'width of the uncertainty around a win rate is proportional to standard deviation / square root of (hands / 100)',
        explanation:
          'The square root is the entire story. To halve your uncertainty you need four times the hands; to divide it by ten you need a hundred times as many. Your edge, meanwhile, does not grow at all, so the ratio of signal to noise improves painfully slowly.',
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
          "A modest assumed edge against a typical assumed standard deviation, over a sample many players would call meaningful. Read the bounds as 'what an ordinary result could look like'.",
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
          'The same assumptions over a sample most players never reach. It is worth looking at these bounds before trusting any win-rate claim, including your own.',
      },
      {
        kind: 'callout',
        tone: 'misconception',
        title: "'I have twenty thousand hands, so I know my win rate'",
        text: "You know an interval, and at that length the interval is usually wide enough to hold both a decent winner and a loser. Quoting the midpoint as a fact throws away the part of the measurement that was doing the honest work. The correct sentence is longer and much less quotable: 'my results are consistent with anything between these two numbers'.",
      },
      {
        kind: 'heading',
        text: 'Risk of ruin',
      },
      {
        kind: 'prose',
        text: 'Now the second question. Suppose you play a game with a genuinely positive edge, staking a fixed amount, and you keep going until either the bankroll is gone or it grows without bound. There is a standard model for how often the first ending happens, and its shape teaches more than its output does.',
      },
      {
        kind: 'formula',
        expression:
          'risk of ruin is approximately e^(-2 x win rate x bankroll / standard deviation^2), with the bankroll in big blinds and both rates per 100 hands',
        explanation:
          'Three features matter more than the formula: risk falls exponentially as the bankroll grows, it falls exponentially as the edge grows, and it rises with the standard deviation, which enters the exponent squared. That squaring is why the standard deviation has more leverage than the other two, though the risk itself does not scale as its square — it cannot, being a probability. Double the standard deviation in the calculator below and watch what the risk actually does.',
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
          "A real edge and a bankroll that sounds substantial when you say it out loud. The model's answer tends to surprise people the first time they see it.",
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
        text: 'That last pair of calculators is the most useful thing on this page. Tripling your edge and tripling your buffer buy you the same reduction in risk, so a player who cannot easily do the first can always do the second. And because the standard deviation is squared, choosing a lower-variance game does more for your survival than either, which is an unglamorous conclusion that most people would rather not reach.',
      },
      {
        kind: 'heading',
        text: 'What the model assumes, and why that matters more than its answer',
      },
      {
        kind: 'list',
        items: [
          'A fixed win rate. Yours is not fixed: it moves with the games you sit in, your concentration, and what you have recently learned.',
          'Independent results with a normal shape. Poker results have fatter tails than a normal curve, because the biggest pots are much bigger than average, and fat tails make this model optimistic.',
          'No change of stakes, ever. Moving up when ahead and down when behind changes the problem completely, and mechanically doing so is one of the few genuinely free improvements available.',
          'A player who does not tilt. There is no term in the formula for the decisions you make after a bad hour, and those are usually the expensive ones.',
          "Playing for ever. 'Ruin before unbounded growth' is mathematically convenient and nobody's actual objective, which is worth remembering before quoting the output as a plan.",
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
        text: 'Sample size tells you how long you must wait before results become evidence. Risk of ruin tells you how large a buffer that wait requires. The uncomfortable part is that they point the same way: the noisier the game, the longer the wait and the bigger the buffer, both at once. The practical response is not to play faster. It is to make the edge larger and the swings smaller where you can, and to judge yourself on decisions in the meantime, because decisions are the only signal that arrives quickly enough to learn from.',
      },
    ],
    keyTakeaways: [
      'Uncertainty about a win rate shrinks with the square root of the number of hands, so cutting it in half takes four times as many hands.',
      'Samples in the tens of thousands of hands usually leave an interval wide enough to contain both a winner and a loser, so the midpoint alone is not a result.',
      'Risk of ruin falls exponentially with bankroll and with edge, and rises with the standard deviation, which enters the exponent squared and makes variance the dominant term.',
      'Tripling the edge and tripling the bankroll reduce risk of ruin identically, so the buffer is the lever available to everyone.',
      'The model assumes a fixed edge, normal results, unchanged stakes, no tilt and infinite play, and those assumptions do not all point the same way. Fat tails and tilt make the real risk higher than the number shown; moving down when the bankroll shrinks, and playing a finite stretch rather than for ever, both make it lower.',
    ],
    quizId: 'quiz-sample-size-and-risk-of-ruin',
    glossaryTerms: ['sample-size', 'risk-of-ruin', 'bankroll', 'standard-deviation', 'variance'],
  },
  {
    id: 'tournament-chips-and-icm',
    title: 'Tournaments: chips stop being units of value',
    summary:
      'Once a payout schedule exists, chips convert to prize equity along a curve rather than a line, and that single fact reshapes stack depth, pressure and short-stack play.',
    topic: 'tournaments',
    difficulty: 'advanced',
    readingOrder: 17,
    estimatedMinutes: 12,
    prerequisites: ['expected-value', 'stack-to-pot-ratio'],
    blocks: [
      {
        kind: 'prose',
        text: 'Everything up to here has treated a chip as a chip: winning one is worth exactly as much as losing one, so maximising chips and maximising value are the same task. A payout schedule breaks that assumption, and once it is broken several familiar conclusions have to be rebuilt.',
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'Nothing of value is awarded here',
        text: 'The tournaments in this lab award no money, no prizes and nothing transferable. A payout schedule appears only as arithmetic to reason about, in the same way a physics problem talks about a falling brick without anybody dropping one. That is enough to study the mathematics, which is the interesting part, and the mathematics turns up wherever a result is converted into a reward through a schedule rather than a straight line.',
      },
      {
        kind: 'heading',
        text: 'Why chips stop being linear',
      },
      {
        kind: 'prose',
        text: 'In a cash game your stack converts to value at a fixed rate. In a tournament your stack converts to an expected share of a fixed prize pool, and that conversion flattens as your stack grows. Doubling a very short stack helps enormously, because being nearly out is very bad. Doubling an already large stack helps much less, because you cannot finish better than first and the prize for first does not grow when you do. The mapping from chips to expected prize is a curve that bends downwards, and every consequence below comes from that one shape.',
      },
      {
        kind: 'formula',
        expression:
          'expected prize = sum over finishing places of (chance of finishing there x prize for that place)',
        explanation:
          'The independent chip model, or ICM, estimates those chances from stack sizes alone: your chance of finishing first is your share of the chips in play, and the later places follow by applying the same rule to whoever is left. It is a crude bridge from chips to prizes, and a genuinely useful one.',
      },
      {
        kind: 'list',
        items: [
          'Read the payout ladder as the prizes still to be won, one for each player left. When the payout ladder pays second place more than last place, the chips you stand to win are worth less each than the chips you stand to lose, so an all-in that is an exact coin flip in chips is a loss in prize terms when your tournament life is on the line. Heads-up it is not: with two players the model is exactly linear in stack size, so a chip-neutral flip is prize-neutral too. A winner-take-all prize is the other linear case, and so is any ladder that pays every place below first the same.',
          'Survival has value of its own, which it never has in a cash game. Folding is sometimes worth chips it would not be worth if chips were linear.',
          'A large stack can pressure a medium one, because busting costs the medium stack far more than the large stack risks, and both players know it.',
          'The break-even equity that the chip arithmetic gives you understates what you need when calling risks elimination. How much it understates depends on the payout schedule and on the other stacks, so it is not a fixed markup you can memorise — and heads-up, where the model is linear, it understates by nothing at all.',
        ],
      },
      {
        kind: 'callout',
        tone: 'misconception',
        title: "'ICM says fold'",
        text: 'ICM is a model with strong assumptions, not an oracle. It ignores position, blind levels, the fact that some players are better than others, and the possibility that the next hand is played badly by everybody. It is at its most trustworthy in the shape of its answers - risking elimination costs more than the chips suggest - and least trustworthy in the exact size of them. Quote the shape, not the decimal.',
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'icm',
          stacks: [300, 100],
          payouts: [70, 30],
        },
        caption:
          'Two players, stacks 300 and 100, prizes 70 and 30. Chip share is 75 / 25. Prize equity is 60 / 40: the short stack is worth more than its chips, because busting the leader is how second place becomes first. Malmuth–Harville, computed here from the stacks and the ladder — not stored as a number.',
      },
      {
        kind: 'heading',
        text: 'Measure your stack in big blinds',
      },
      {
        kind: 'prose',
        text: "In a cash game stack depth changes slowly. In a tournament the blinds climb, so the same number of chips is a deep stack at one level and a short one two levels later. The only stable unit is the big blind, and the useful question about a stack is never 'how many chips' but 'how many bets'. A hundred big blinds has room for a raise, a call, a bet and a real decision on every street. Ten big blinds has room for one commitment.",
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'spr',
          effectiveStack: 98,
          pot: 6,
        },
        caption:
          'Measured in big blinds: a 100 big blind stack raised to 2 and both blinds called, leaving 98 behind with 6 in the middle. Several streets of decisions are still ahead.',
      },
      {
        kind: 'liveCalculation',
        calculation: {
          kind: 'spr',
          effectiveStack: 10,
          pot: 6,
        },
        caption:
          'The identical preflop action from a 12 big blind stack: 10 behind, 6 in the middle. Barely more than one pot-sized bet remains, so the flop is effectively the last decision.',
      },
      {
        kind: 'prose',
        text: 'That is the same arithmetic as the stack-to-pot ratio lesson, and it is doing the same work. What tournaments add is that the ratio drifts downwards on its own as the blinds rise, whether or not you play a hand.',
      },
      {
        kind: 'heading',
        text: 'Why short stacks push or fold',
      },
      {
        kind: 'prose',
        text: 'With very few big blinds, the intermediate actions stop existing in any useful sense. Raising a quarter of your stack and then folding to a re-raise throws away chips you cannot spare. Raising a quarter of your stack and then calling the rest is moving all in with extra steps and less fold equity. So the decision collapses to two options: all in, or fold. This is not a stylistic preference or a display of aggression; it is what happens to a decision tree when the stack is too small to hold branches.',
      },
      {
        kind: 'prose',
        text: 'It also makes short-stack play the most analysable part of tournaments. A two-option decision can be studied exhaustively in a way that a deep-stacked river spot never can, which is why this corner of the game has clearer answers than the rest of it. Clearer, but still conditional: every answer depends on assumptions about how often opponents call.',
      },
      {
        kind: 'list',
        items: [
          'Blinds and antes mean that folding every hand has a growing cost, so waiting is not free and gets less free every level.',
          'Moving in first carries fold equity; calling an all-in carries none. That is the main reason a short stack would rather be the one applying pressure, under any reasonable assumption about how often opponents fold.',
          'Whether you cover your opponent or they cover you changes the calculation more than most players expect, because only the covered stack can actually be eliminated.',
          'The chip price to call an all-in is exact arithmetic, and it is the floor rather than the requirement once elimination is on the table.',
        ],
      },
      {
        kind: 'heading',
        text: 'The bubble, and the jumps up the ladder',
      },
      {
        kind: 'prose',
        text: 'The distortion is largest wherever the payout schedule jumps: just before the first paid place, and at every step near the end. At those moments the difference between finishing one place higher and one place lower is at its largest, so the cost of elimination peaks and the value of chips won is at its lowest by comparison. The result is a stretch of play where most players correctly become unwilling to risk elimination, which in turn creates exactly the pressure that anyone with chips to spare can apply. Both halves of that come from the same downward-bending curve.',
      },
      {
        kind: 'callout',
        tone: 'insight',
        title: 'Two games, one deck',
        text: 'Tournament and cash decisions differ because the objective differs, not because the cards behave differently. Equity, pot odds and fold equity are computed identically in both. What changes is the units the answer is converted into before you compare it with the alternative - and that conversion is the whole of tournament strategy.',
      },
    ],
    keyTakeaways: [
      'A payout schedule makes chips convert to expected prize along a curve that bends downwards, so chips won are worth less each than chips risked.',
      'ICM estimates finishing chances from stack sizes alone, which makes it a useful first approximation and a poor oracle: trust its direction, not its decimals.',
      'Stack depth in a tournament is only meaningful in big blinds, because the blinds rise and the ratio falls even when you fold every hand.',
      'Short stacks collapse to all-in or fold because the stack is too small to support later decisions, not because aggression is a virtue.',
      'Chip break-even equity is a floor: when calling risks elimination you need more, and how much more depends on the schedule and the other stacks.',
    ],
    quizId: 'quiz-tournament-chips-and-icm',
    glossaryTerms: ['icm', 'push-fold', 'm-ratio', 'effective-stack', 'ante', 'river', 'stack'],
  },
];

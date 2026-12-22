/** What the hand ranking chart says. The words and the example cards, strongest first. */

export interface HandRanking {
  /** Matches the engine's `HAND_CATEGORY`, which a test holds, because this package has no engine. */
  readonly category: number;
  readonly name: string;
  readonly meaning: string;
  readonly example: readonly string[];
}

export const HAND_RANKINGS: readonly HandRanking[] = [
  {
    category: 8,
    name: 'Straight flush',
    meaning: 'Five in a row, all one suit.',
    example: ['9h', '8h', '7h', '6h', '5h'],
  },
  {
    category: 7,
    name: 'Four of a kind',
    meaning: 'Four cards of one rank.',
    example: ['Qs', 'Qh', 'Qd', 'Qc', '4s'],
  },
  {
    category: 6,
    name: 'Full house',
    meaning: 'Three of one rank and two of another.',
    example: ['Js', 'Jh', 'Jd', '8c', '8s'],
  },
  {
    category: 5,
    name: 'Flush',
    meaning: 'Five cards of one suit.',
    example: ['Ad', 'Jd', '8d', '6d', '2d'],
  },
  { category: 4, name: 'Straight', meaning: 'Five in a row.', example: ['Ts', '9h', '8d', '7c', '6s'] },
  {
    category: 3,
    name: 'Three of a kind',
    meaning: 'Three cards of one rank.',
    example: ['7s', '7h', '7d', 'Kc', '2s'],
  },
  {
    category: 2,
    name: 'Two pair',
    meaning: 'Two cards of one rank and two of another.',
    example: ['Ks', 'Kh', '5d', '5c', '9s'],
  },
  {
    category: 1,
    name: 'One pair',
    meaning: 'Two cards of one rank.',
    example: ['Ts', 'Th', 'Ad', '6c', '3s'],
  },
  {
    category: 0,
    name: 'High card',
    meaning: 'None of these. The highest card counts.',
    example: ['As', 'Jh', '8d', '5c', '2s'],
  },
];

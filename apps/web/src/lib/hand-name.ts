/** Names a made hand the way a beginner would say it, without the side cards the engine lists. */

import { categoryOf, describeScore, HAND_CATEGORY, type HandScore } from '@prl/poker-engine';

export function plainHandName(score: HandScore): string {
  const described = describeScore(score);
  const [first = '', second = ''] = described.split(', ');
  switch (categoryOf(score)) {
    case HAND_CATEGORY.highCard:
      return `no pair, ${first.replace('high card ', '')} high`;
    case HAND_CATEGORY.pair:
      return `a ${first}`;
    case HAND_CATEGORY.twoPair:
      return described.split(', ').slice(0, 2).join(', ');
    case HAND_CATEGORY.threeOfAKind:
    case HAND_CATEGORY.fourOfAKind:
      return `${first.replace(' of a kind', '')} ${second}`;
    default:
      return `a ${described}`;
  }
}

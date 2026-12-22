/**
 * The tips `apps/web` attaches, held to the same one-sentence rule as `UI_TIPS` by the same check
 * (`test/tips-copy.test.ts`). Keyed by what they sit beside.
 */

import { type TipCopy, UI_TIPS } from '@prl/ui/tips';

export const WEB_TIPS = {
  legendSetting: {
    term: 'the opponent setting',
    text: 'It changes how the bot plays and whether the Coach can help you during the hand.',
  },
  // The Coach's own wording, so the hand review never explains one figure two ways.
  shareOfPot: UI_TIPS.heroShare,
  callNeeds: UI_TIPS.breakEven,
} as const satisfies Readonly<Record<string, TipCopy>>;

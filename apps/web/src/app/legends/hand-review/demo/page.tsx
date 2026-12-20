/** The bundled example has its own address so a failed live review cannot pass for a learner's hand. */

import { Callout } from '@prl/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactElement } from 'react';
import { PostHandComparison } from '@/components/PostHandComparison.tsx';
import { HAND_COMPARISON_BIG_BLIND } from '@/fixtures/legends.ts';
import { demoHandComparison } from '@/lib/legends-data.ts';
import { HandReviewHeader } from '../page.tsx';

export const metadata: Metadata = {
  title: 'A finished hand, reviewed — worked example',
  description:
    'A bundled sample hand, reviewed decision by decision. Not one of yours: this is the worked ' +
    'example, at a demo address.',
};

const REVIEW_PATH = '/review';

export default function HandReviewDemoPage(): ReactElement {
  return (
    <div className="prl-legend-page">
      <HandReviewHeader />
      <Callout tone="warning" title="This is a bundled sample hand, not one of yours">
        <p>
          Nobody here played it. It ships with the app so you can read a review before you have a hand of your
          own.
        </p>
        <p>
          To review one of yours, open it from <Link href={REVIEW_PATH}>your hand history</Link>.
        </p>
      </Callout>
      <PostHandComparison bigBlind={HAND_COMPARISON_BIG_BLIND} comparison={demoHandComparison()} />
    </div>
  );
}

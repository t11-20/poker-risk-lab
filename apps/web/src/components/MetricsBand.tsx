'use client';

/**
 * The four project figures, counting up when the band is revealed. Each is checkable. The hand count
 * is `pnpm run test:exhaustive`, the scenarios are `packages/content`, the profiles are `PROFILES`.
 * The zero claims only that no figure is produced by a lookup, since the bundled fallback stores some.
 * `useCountUp` seeds with the first value, so the figure must change after mount to count. The server
 * and no-script render show the real figure. It drops to zero only while the band is hidden, and
 * under reduced motion never.
 */

import { Metric, useReveal } from '@prl/ui';
import { type ReactElement, useEffect, useState } from 'react';

interface ProjectFigure {
  readonly label: string;
  readonly value: number;
  readonly note: string;
}

const FIGURES: readonly ProjectFigure[] = [
  {
    label: 'Seven-card hands verified',
    value: 133_784_560,
    note: 'Every possible seven-card hand, checked against published counts.',
  },
  {
    label: 'Teaching scenarios',
    value: 36,
    note: 'Each one is re-checked by the tests that run before a release.',
  },
  {
    label: 'Opponent profiles',
    value: 12,
    note: 'Computer playing styles, each with sixteen traits. Not real people.',
  },
  {
    label: 'Figures read from an odds table',
    value: 0,
    note: 'Each number is worked out from the cards. If that fails you see a stored example, labelled as one.',
  },
];

export function MetricsBand(): ReactElement {
  const { ref, revealed } = useReveal<HTMLDivElement>();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  return (
    <div className="prl-reveal prl-metrics" data-revealed={revealed ? 'true' : 'false'} ref={ref}>
      {FIGURES.map((figure) => (
        <Metric
          countUp={mounted}
          key={figure.label}
          label={figure.label}
          note={figure.note}
          size="lg"
          unit={null}
          value={mounted && !revealed ? 0 : figure.value}
        />
      ))}
    </div>
  );
}

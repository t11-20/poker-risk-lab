'use client';

import { METHOD_CHIP } from '@prl/ui';
import { type ReactElement, useEffect, useRef } from 'react';
import { spotGlance, trackGlanceHeight } from '../lib/spot-glance.ts';
import type { FieldKey } from '../lib/spot-validate.ts';
import type { ReportState } from '../lib/use-spot-report.ts';

/** One editor per page, so a fixed id for the glance's link to land on. */
export const NUMBERS_ID = 'spot-numbers';

/** The headline figures, kept in view while the inputs scroll. Not a live region: it changes per key. */
export function NumbersGlance({
  state,
  waiting,
}: {
  readonly state: ReportState;
  readonly waiting?: FieldKey | undefined;
}): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  const glance = spotGlance(state, waiting);
  useEffect(() => {
    const strip = ref.current;
    return strip == null ? undefined : trackGlanceHeight(strip, document.documentElement);
  }, []);
  return (
    <div className="prl-spot-editor__glance" ref={ref}>
      <p className="prl-spot-editor__glance-figures" data-state={state.kind}>
        {glance.figures.map((figure) => (
          <span className="prl-spot-editor__glance-figure" key={figure.label}>
            {figure.label}
            {figure.method === undefined ? null : (
              <>
                {' '}
                <span className="prl-spot-editor__glance-method" aria-hidden="true">
                  {METHOD_CHIP[figure.method].glyph}
                </span>
              </>
            )}
            {figure.value === '' ? null : (
              <span className="prl-spot-editor__glance-value">{` ${figure.value}`}</span>
            )}
            {figure.interval === undefined ? null : (
              <span className="prl-spot-editor__glance-interval">
                {' '}
                <span>{figure.interval}</span>
              </span>
            )}
            {figure.method === undefined ? null : (
              <span className="prl-visually-hidden">{`, ${METHOD_CHIP[figure.method].label}`}</span>
            )}
          </span>
        ))}
        <span className="prl-spot-editor__glance-state">{glance.state}</span>
      </p>
      <a className="prl-spot-editor__to-numbers" href={`#${NUMBERS_ID}`}>
        All numbers
      </a>
    </div>
  );
}

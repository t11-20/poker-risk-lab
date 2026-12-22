/**
 * A hairlined surface with an optional header. Depth is a surface step and a hairline, never a shadow
 * (§4.1). The title is the whole heading: no number or kicker beside it (§9).
 * No accessible name on the `<section>`, so it does not become a `region` landmark; pages own landmarks.
 * `headingLevel` defaults to 2 and can never be 1.
 */

import type { ReactElement, ReactNode } from 'react';
import { cx } from '../cx.ts';
import type { HeadingLevel } from './AssumptionList.tsx';

export type PanelTone = 'panel' | 'raised' | 'inset';

export interface PanelProps {
  readonly children: ReactNode;
  /** Without it, no heading is emitted. */
  readonly title?: string;
  readonly headingLevel?: HeadingLevel;
  readonly tone?: PanelTone;
  readonly actions?: ReactNode;
  /** `div` where a heading outline is not wanted. */
  readonly as?: 'section' | 'article' | 'div';
  readonly id?: string;
  readonly className?: string;
}

export function Panel({
  children,
  title,
  headingLevel = 2,
  tone = 'panel',
  actions,
  as = 'section',
  id,
  className,
}: PanelProps): ReactElement {
  const Tag = as;
  const Heading = `h${headingLevel}` as const;
  const hasHeader = title !== undefined || actions !== undefined;

  return (
    <Tag className={cx('prl-panel', className)} data-tone={tone} id={id}>
      {hasHeader ? (
        <header className="prl-panel__header">
          {title === undefined ? null : <Heading className="prl-panel__title">{title}</Heading>}
          {actions === undefined ? null : <div className="prl-panel__actions">{actions}</div>}
        </header>
      ) : null}
      <div className="prl-panel__body">{children}</div>
    </Tag>
  );
}

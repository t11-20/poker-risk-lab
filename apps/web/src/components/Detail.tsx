import type { ReactElement, ReactNode } from 'react';

/** One closed, native disclosure of optional detail. Never for an assumption or a disclaimer. */
export function Detail({
  summary,
  children,
}: {
  readonly summary: ReactNode;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <details className="prl-disclose">
      <summary className="prl-disclose__summary">{summary}</summary>
      <div className="prl-disclose__body">{children}</div>
    </details>
  );
}

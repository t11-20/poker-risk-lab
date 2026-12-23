import type { ReactElement, ReactNode } from 'react';

/** One closed, native disclosure in the Lab's optional detail. Never for an assumption, which stays open. */
export function Detail({
  summary,
  children,
}: {
  readonly summary: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <details className="prl-disclose">
      <summary className="prl-disclose__summary">{summary}</summary>
      <div className="prl-disclose__body">{children}</div>
    </details>
  );
}

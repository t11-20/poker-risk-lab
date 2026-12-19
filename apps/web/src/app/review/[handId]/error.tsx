'use client';

/**
 * The hand replay's error boundary. An unreachable API never lands here, because the page renders a
 * fixture or an explanation instead. Next replaces a server error's message with a `digest`, so this
 * shows the digest and does not guess the cause. `retry()` re-fetches; `reset()` would re-render the
 * same failed server payload. The reason stays in the log because an error message can carry parts of
 * the request.
 */

import { Button } from '@prl/ui';
import type { ReactElement } from 'react';

export default function HandReviewError({
  error,
  retry,
}: {
  readonly error: Error & { readonly digest?: string };
  readonly retry: () => void;
}): ReactElement {
  return (
    <div className="prl-container">
      <div className="prl-error" role="alert">
        <p className="prl-error__title">
          <span aria-hidden="true">! </span>
          Error — this hand could not be loaded
        </p>
        <p>
          The request reached the server and the server refused it. The reason is kept in the server log, not
          shown here. You can try again.
        </p>
        {error.digest === undefined ? null : (
          <p>
            <span className="prl-label">Log reference</span> <code className="prl-mono">{error.digest}</code>
          </p>
        )}
        <div className="prl-btn-row">
          <Button variant="primary" onClick={() => retry()}>
            Try again
          </Button>
          <a className="prl-btn prl-btn--secondary" href="/review">
            Back to hand history
          </a>
        </div>
      </div>
    </div>
  );
}

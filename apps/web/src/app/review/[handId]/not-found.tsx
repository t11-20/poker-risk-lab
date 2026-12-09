import type { ReactElement } from 'react';
import '../../../styles/page.css';

export default function ReviewNotFound(): ReactElement {
  return (
    <div className="prl-container prl-review-page">
      <header className="prl-page-head">
        <p className="prl-eyebrow">
          <a className="prl-crumb" href="/review">
            Hand history
          </a>
        </p>
        <h1 className="prl-display-2 prl-page-head__title">No hand with this id</h1>
        <p className="prl-page-head__standfirst">
          It may belong to another session, or the link was cut short.
        </p>
      </header>
      <p className="prl-btn-row">
        <a className="prl-btn prl-btn--primary prl-btn--md" href="/review">
          Back to your hand history
        </a>
      </p>
    </div>
  );
}

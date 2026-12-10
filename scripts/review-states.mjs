/**
 * The two states of /review the browser gates sweep. A route that rendered the other one would score the
 * wrong page in silence, so each sweep checks the state first. `test` runs stringified in the page.
 */
export const REVIEW_EMPTY = {
  what: 'the empty hand history',
  test: "document.querySelector('main .prl-empty') !== null && !document.querySelector('.prl-review-table')",
};

/** The sample rows a web app with no API behind it serves, which is the only populated list a gate can reach. */
export const REVIEW_SAMPLE_ROWS = {
  what: 'the sample hand list',
  test: 'document.querySelectorAll(\'.prl-review-table a[href^="/review/"]\').length >= 2',
};

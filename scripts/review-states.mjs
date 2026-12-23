/**
 * The two states of /review the browser gates sweep. A route that rendered the other one would score the
 * wrong page in silence, so each sweep checks the state first. `test` runs stringified in the page.
 */
export const REVIEW_EMPTY = {
  what: 'the empty hand history',
  test: "document.querySelector('main .prl-empty') !== null && !document.querySelector('.prl-review-table')",
};

/** The sample rows a web app with no API serves: the only populated list a gate can reach. */
export const REVIEW_SAMPLE_ROWS = {
  what: 'the sample hand list',
  test: 'document.querySelectorAll(\'.prl-review-table a[href^="/review/"]\').length >= 2',
};

/** The bundled hand whose review points to a decision, so three gates can measure and press that row. */
export const WORTH_ROUTE = '/review/hand-0042';

export const WORTH_ROW = '.prl-replay__worth';

/** `boxes` is zero for a row that is missing or painted nowhere. */
export const WORTH_STATE = `(() => {
  const row = document.querySelector('${WORTH_ROW}');
  const own = [...document.querySelectorAll('.prl-timeline__marker[data-viewer="true"]')];
  const button = row?.querySelector('button') ?? null;
  return {
    boxes: row?.getClientRects().length ?? 0,
    sentence: row?.querySelector('p')?.textContent ?? '',
    button: button?.textContent.trim() ?? null,
    here: row?.querySelector('.prl-replay__worth-here')?.textContent.trim() ?? null,
    open: own.findIndex((marker) => marker.getAttribute('aria-current') === 'step') + 1,
  };
})()`;

/** Before the press the row must offer the way there. After it, the replay must be on that decision. */
export function worthRowProblem(state, pressed) {
  if (state.boxes === 0) return 'the row for the decision worth a look is missing';
  const named = Number(
    /^Decision (\d+) is worth a look: .+ was ahead by [\d,.]+ units?\.$/u.exec(state.sentence)?.[1],
  );
  if (!Number.isInteger(named)) return `the row reads "${state.sentence}"`;
  if (!pressed) {
    if (state.button !== 'Go to it') return `the row offers "${state.button ?? 'no button'}", not "Go to it"`;
    return state.open === named ? 'the replay already stands on it, so a press proves nothing' : null;
  }
  if (state.open !== named) return `the press opened decision ${state.open}, not ${named}`;
  return state.button === null && state.here === 'You are on it'
    ? null
    : 'the row does not say you are on it';
}

/** Takes the row away, for the control each gate runs. */
export const REMOVE_WORTH_ROW = `document.querySelector('${WORTH_ROW}')?.remove()`;

/**
 * The guided tour's steps, its one storage key and its state, apart from React so `node --test` can
 * drive them. `GuidedTour` renders the state and `TourButton` opens it, through `tourStore`.
 *
 * It opens by itself on `/lab`, at most once a page load, and never moves focus when it does. The key
 * is written only when the reader presses Skip or Close, so a reader who never answered it, or put it
 * away with Escape, sees it again on their next load of `/lab`. Storage that throws reads as
 * "unreadable", and the tour then stays shut rather than reappear on every load; the "How to use"
 * button still opens it.
 */

export const TOUR_DISMISSED_KEY = 'prl.tour.dismissed';

/** The only page the tour opens on by itself. */
export const TOUR_FIRST_VISIT_PATH = '/lab';

/** The open panel's height above the window's bottom edge, set on the root and read by tour.css. */
export const TOUR_INSET_PROPERTY = '--prl-tour-inset';

type TourLayoutWindow = Pick<
  Window & typeof globalThis,
  'getComputedStyle' | 'ResizeObserver' | 'addEventListener' | 'removeEventListener'
>;

export function watchTourLayout(
  panel: HTMLElement,
  body: HTMLElement | null,
  measureInset: () => void,
  view: TourLayoutWindow = window,
): { measure: () => void; disconnect: () => void } {
  const measureCue = (): void => {
    // Short viewports scroll the whole panel. Taller ones scroll only the steps.
    const scroller = view.getComputedStyle(panel).overflowY === 'auto' ? panel : body;
    const hasMore =
      scroller !== null && scroller.scrollHeight > scroller.clientHeight + scroller.scrollTop + 1;
    panel.toggleAttribute('data-scroll-cue', scroller === panel && hasMore);
    body?.toggleAttribute('data-scroll-cue', scroller === body && hasMore);
  };
  const measure = (): void => {
    measureCue();
    measureInset();
  };
  measure();
  const observer = new view.ResizeObserver(measure);
  observer.observe(panel);
  if (body !== null) observer.observe(body);
  // A list can grow while the scrollport stays capped at the same size.
  const steps = body?.firstElementChild;
  if (steps != null) observer.observe(steps);
  panel.addEventListener('scroll', measureCue);
  body?.addEventListener('scroll', measureCue);
  view.addEventListener('resize', measure);
  return {
    measure,
    disconnect: () => {
      observer.disconnect();
      panel.removeEventListener('scroll', measureCue);
      body?.removeEventListener('scroll', measureCue);
      view.removeEventListener('resize', measure);
    },
  };
}

/** The spot editor, which holds three steps' targets. With no query it opens a blank spot. */
export const SPOT_EDITOR_HREF = '/lab/spots/edit';

/** The first lesson in reading order, which `guided-tour.test.ts` holds to the content package. */
export const FIRST_LESSON_HREF = '/learn/hand-flow';

/** An Intro scenario, so a first decision is an easy one. */
export const INTRO_SCENARIO_HREF = '/lab/fl-flush-draw-counting-outs';

/** Which guide a page gets: the table's, the Lab's, the spot editor's, or the whole path elsewhere. */
export type TourGuideId = 'path' | 'table' | 'lab-index' | 'lab' | 'spot-editor';

export type TourStepId =
  | 'learn'
  | 'try'
  | 'play'
  | 'review'
  | 'hole-cards'
  | 'board'
  | 'price'
  | 'actions'
  | 'coach'
  | 'pick-scenario'
  | 'situation'
  | 'choose'
  | 'why'
  | 'hand-board'
  | 'run'
  | 'result';

export interface TourStep {
  /** Also the value the root's `data-tour-showing` takes while the step is shown. */
  readonly id: TourStepId;
  readonly title: string;
  /** One sentence. */
  readonly text: string;
  /** The part "Show me" outlines, one selector so tour.css can outline it too. */
  readonly target: string;
  /** Where "Show me" goes when the target is not on this page. */
  readonly href: string | null;
  /** One sentence, shown when the target is not on the page. */
  readonly missing: string;
}

const IN_THE_EDITOR = 'This part is in the spot editor, which has not finished loading yet.';
const AT_THE_TABLE = 'This part appears once you sit down and a hand is dealt.';
const ON_YOUR_TURN = 'This part appears when it is your turn to act.';
const LOADING = 'This part has not finished loading yet.';
const tagged = (id: TourStepId): string => `[data-tour="${id}"]`;

/** On a scenario page these stay put, so "Show me" never swaps the reader's scenario for another. */
const SITUATION: TourStep = {
  id: 'situation',
  title: 'Read the situation',
  text: 'See your cards, the shared cards and the bet you face.',
  target: '.prl-stage__spot .prl-table',
  href: null,
  missing: LOADING,
};

const CHOOSE: TourStep = {
  id: 'choose',
  title: 'Choose',
  text: 'Pick Fold, Call or Raise, as you would at a table.',
  target: '.prl-stage .prl-action-bar__actions',
  href: null,
  missing: 'You have chosen already, so use Choose again to bring the buttons back.',
};

const WHY: TourStep = {
  id: 'why',
  title: 'Read why',
  text: 'After you choose, the reasoning explains what each choice is worth.',
  target: '.prl-stage__reveal > .prl-stage__half:not(.prl-stage__half ~ .prl-stage__half)',
  href: null,
  missing: 'The reasoning appears once you choose.',
};

/** Off a scenario page the same steps open the Intro scenario. */
const toIntro = (step: TourStep): TourStep => ({ ...step, href: INTRO_SCENARIO_HREF });

const REVIEW: TourStep = {
  id: 'review',
  title: 'Look back at it',
  text: 'Open a hand you played and step through each decision again.',
  target: tagged('review'),
  href: '/review',
  missing: 'There are no hands to look back at yet, so play one at a table first.',
};

export const TOUR_GUIDES: Readonly<Record<TourGuideId, readonly TourStep[]>> = {
  path: [
    {
      id: 'learn',
      title: 'Learn the rules',
      text: 'Lesson 1 shows how a hand of poker runs, one step at a time.',
      target: tagged('learn'),
      href: FIRST_LESSON_HREF,
      missing: LOADING,
    },
    {
      id: 'try',
      title: 'Try one decision',
      text: 'An easy Lab scenario asks what you would do with one hand.',
      target: SITUATION.target,
      href: INTRO_SCENARIO_HREF,
      missing: LOADING,
    },
    {
      id: 'play',
      title: 'Play a hand',
      text: 'Sit at a practice table against computer players.',
      target: '.prl-play__controls',
      href: '/play',
      missing: LOADING,
    },
    REVIEW,
  ],
  table: [
    {
      id: 'hole-cards',
      title: 'Your two cards',
      text: 'These two cards are yours, and only you can see them.',
      target: tagged('hole-cards'),
      href: null,
      missing: AT_THE_TABLE,
    },
    {
      id: 'board',
      title: 'The shared cards',
      text: 'Up to five cards in the middle that every player can use.',
      target: '.prl-play .prl-table__board',
      href: null,
      missing: AT_THE_TABLE,
    },
    {
      id: 'price',
      title: 'What it costs to stay in',
      text: 'The pot is what you can win, and the Call button shows the price.',
      target: '.prl-play .prl-action-bar__price',
      href: null,
      missing: ON_YOUR_TURN,
    },
    {
      id: 'actions',
      title: 'Fold, Call or Raise',
      text: 'Fold gives up the hand, Call pays to stay in, and Raise bets more.',
      target: '.prl-play .prl-action-bar__actions',
      href: null,
      missing: ON_YOUR_TURN,
    },
    {
      id: 'coach',
      title: 'The Coach explains',
      text: 'The Coach shows your odds and what each choice is worth, with its assumptions.',
      target: tagged('coach'),
      href: null,
      missing: AT_THE_TABLE,
    },
  ],
  'lab-index': [
    {
      id: 'pick-scenario',
      title: 'Pick a scenario',
      text: 'Choose a spot from the list to practise one decision.',
      target: tagged('pick-scenario'),
      href: '/lab',
      missing: 'The scenario list is not showing here, so clear the filters to bring it back.',
    },
    toIntro(SITUATION),
    toIntro(CHOOSE),
    toIntro(WHY),
  ],
  lab: [SITUATION, CHOOSE, WHY],
  'spot-editor': [
    {
      id: 'hand-board',
      title: 'Set your hand and board',
      text: 'Choose your two cards and the shared cards on the table.',
      target: tagged('hand-board'),
      href: SPOT_EDITOR_HREF,
      missing: IN_THE_EDITOR,
    },
    {
      id: 'run',
      title: 'Run it',
      text: 'The numbers work themselves out again each time you change a card.',
      target: tagged('run'),
      href: SPOT_EDITOR_HREF,
      missing: IN_THE_EDITOR,
    },
    {
      id: 'result',
      title: 'Read the result',
      text: 'Compare how often you win with what a call costs you.',
      target: tagged('result'),
      href: SPOT_EDITOR_HREF,
      missing: IN_THE_EDITOR,
    },
  ],
};

/** The panel's title, so a reader can tell the guide is about the page they are on. */
export const TOUR_GUIDE_TITLES: Readonly<Record<TourGuideId, string>> = {
  path: 'How to use Poker Risk Lab',
  table: 'How a hand works',
  'lab-index': 'How the Lab works',
  lab: 'How the Lab works',
  'spot-editor': 'How the spot editor works',
};

export function tourGuideFor(pathname: string): TourGuideId {
  if (pathname === '/play' || pathname.startsWith('/play/')) return 'table';
  if (pathname === SPOT_EDITOR_HREF) return 'spot-editor';
  // The saved spots list holds no scenario, so it gets the list's guide, which goes to one.
  if (pathname === TOUR_FIRST_VISIT_PATH || pathname === '/lab/spots') return 'lab-index';
  if (pathname.startsWith(`${TOUR_FIRST_VISIT_PATH}/`)) return 'lab';
  return 'path';
}

/** Every step id once. A step two guides share differs only in where "Show me" goes. */
export const TOUR_STEPS: readonly TourStep[] = [
  ...new Map(
    Object.values(TOUR_GUIDES).flatMap((steps) => steps.map((step) => [step.id, step] as const)),
  ).values(),
];

export function tourStep(id: TourStepId): TourStep {
  const step = TOUR_STEPS.find((candidate) => candidate.id === id);
  if (step === undefined) throw new Error(`no tour step ${id}`);
  return step;
}

/** A getter, because reading `window.localStorage` itself throws when storage is blocked. */
export type TourStorage = () => Pick<Storage, 'getItem' | 'setItem'>;

export type DismissalRead = 'dismissed' | 'not-dismissed' | 'unreadable';

export function readTourDismissal(storage: TourStorage): DismissalRead {
  try {
    return storage().getItem(TOUR_DISMISSED_KEY) === null ? 'not-dismissed' : 'dismissed';
  } catch {
    return 'unreadable';
  }
}

/** False when storage refused, and the tour is then shut for this page load only. */
export function rememberTourDismissal(storage: TourStorage): boolean {
  try {
    storage().setItem(TOUR_DISMISSED_KEY, '1');
    return true;
  } catch {
    return false;
  }
}

/** Skip and Close answer the guide and are remembered. Escape only puts it away for this page load. */
export function closeTour(store: TourStore, storage: TourStorage, how: 'button' | 'escape'): void {
  if (how === 'button') rememberTourDismissal(storage);
  store.dispatch({ type: 'close' });
}

/**
 * Not when the address has a fragment: the panel mounts after the browser has scrolled to it, and a
 * part near the end of the page, which cannot scroll to the top, would sit under the panel.
 */
export function opensByItself(
  pathname: string,
  read: DismissalRead,
  alreadyOpened: boolean,
  hasFragment = false,
): boolean {
  return pathname === TOUR_FIRST_VISIT_PATH && read === 'not-dismissed' && !alreadyOpened && !hasFragment;
}

export interface TourState {
  readonly open: boolean;
  /** Decides the close button's word: a tour nobody asked for is skipped, one they asked for closed. */
  readonly opener: 'first-visit' | 'button' | null;
  /** Chosen for the page it opened on, kept through a "Show me" trip, and changed by any other one. */
  readonly guide: TourGuideId;
  readonly step: TourStepId | null;
  /** Whether the shown step's target was found on the page. */
  readonly found: 'shown' | 'missing' | null;
  /** The path a "Show me" navigation is heading to, so arriving there keeps the step. */
  readonly awaiting: string | null;
  /** Bumped by every "Show me", so showing the same step again reveals it again. */
  readonly shown: number;
  /** Bumped when the panel should take focus. A first-visit open never bumps it. */
  readonly focusRequest: number;
  /** Set by any opening or closing, so this page load never opens it by itself a second time. */
  readonly settled: boolean;
  /**
   * Set when the guide opens and kept until it closes, so the step list or the "Show steps" button
   * never unmounts under focus and Escape always finds the panel.
   */
  readonly compact: boolean;
  /** A compact guide's steps stay hidden until the reader asks. Reset when the guide closes. */
  readonly stepsExpanded: boolean;
}

export const INITIAL_TOUR_STATE: TourState = {
  open: false,
  opener: null,
  guide: 'path',
  step: null,
  found: null,
  awaiting: null,
  shown: 0,
  focusRequest: 0,
  settled: false,
  compact: false,
  stepsExpanded: false,
};

export type TourAction =
  | { readonly type: 'open-first-visit' }
  | { readonly type: 'open-from-button'; readonly pathname: string }
  | { readonly type: 'close' }
  | { readonly type: 'set-steps-expanded'; readonly expanded: boolean }
  | { readonly type: 'show'; readonly step: TourStepId; readonly awaiting: string | null }
  | { readonly type: 'found' | 'missing'; readonly step: TourStepId }
  | { readonly type: 'navigated'; readonly pathname: string };

/**
 * Compactness is fixed while the guide stays open, so no focused control unmounts. "How to use" and
 * "Show me" never open it compact; a guide already open keeps the choice it opened with.
 */
function compactnessOnOpen(state: TourState, compact: boolean): Pick<TourState, 'compact' | 'stepsExpanded'> {
  if (state.open) return { compact: state.compact, stepsExpanded: state.stepsExpanded };
  return { compact, stepsExpanded: false };
}

export function tourReducer(state: TourState, action: TourAction): TourState {
  switch (action.type) {
    case 'open-first-visit':
      if (state.open || state.settled) return state;
      return {
        ...state,
        open: true,
        opener: 'first-visit',
        guide: tourGuideFor(TOUR_FIRST_VISIT_PATH),
        compact: true,
        stepsExpanded: false,
        settled: true,
      };
    case 'open-from-button':
      return {
        ...state,
        open: true,
        opener: state.open ? state.opener : 'button',
        guide: state.open ? state.guide : tourGuideFor(action.pathname),
        ...compactnessOnOpen(state, false),
        // "How to use" asks for the steps, so a compact first-visit guide that is already open shows them.
        stepsExpanded: state.open,
        focusRequest: state.focusRequest + 1,
        settled: true,
      };
    case 'set-steps-expanded':
      if (!state.open || state.stepsExpanded === action.expanded) return state;
      return { ...state, stepsExpanded: action.expanded };
    case 'close':
      return { ...INITIAL_TOUR_STATE, focusRequest: state.focusRequest, settled: true };
    case 'show':
      return {
        ...state,
        open: true,
        opener: state.opener ?? 'button',
        ...compactnessOnOpen(state, false),
        step: action.step,
        found: null,
        awaiting: action.awaiting,
        shown: state.shown + 1,
        settled: true,
      };
    case 'found':
    case 'missing':
      if (state.step !== action.step) return state;
      return { ...state, found: action.type === 'found' ? 'shown' : 'missing' };
    case 'navigated':
      if (state.awaiting === action.pathname) return { ...state, awaiting: null };
      // Opened by itself and never used, so it stays on the Lab. The key is not written: it was not answered.
      if (state.opener === 'first-visit' && state.shown === 0) {
        return { ...INITIAL_TOUR_STATE, focusRequest: state.focusRequest, settled: true };
      }
      // Somewhere the reader went on their own, so the outline would point at nothing they chose.
      return { ...state, guide: tourGuideFor(action.pathname), step: null, found: null, awaiting: null };
    default:
      return state;
  }
}

export interface TourStore {
  readonly getSnapshot: () => TourState;
  readonly subscribe: (listener: () => void) => () => void;
  readonly dispatch: (action: TourAction) => void;
}

/** A store outside React, so the header's button and the panel share one state. */
export function createTourStore(initial: TourState = INITIAL_TOUR_STATE): TourStore {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispatch: (action) => {
      const next = tourReducer(state, action);
      if (next === state) return;
      state = next;
      for (const listener of listeners) listener();
    },
  };
}

export const tourStore: TourStore = createTourStore();

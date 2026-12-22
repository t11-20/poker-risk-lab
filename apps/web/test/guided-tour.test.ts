/**
 * The guided tour: when it opens by itself, what skipping and reopening do, a storage that throws, and
 * the copy. `lib/tour.ts` holds all of it apart from React, so it runs here without a DOM (ADR 0008);
 * the panel's wiring is read from its source, the way `units-badge.test.ts` reads its badge.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { lessonsInReadingOrder, scenarios } from '@prl/content';
import { tipSentenceProblems } from '@prl/ui/tips';
import { declarationsOf, withMedia } from '../../../packages/ui/test/support/css-math.ts';
import { firstLesson } from '../src/lib/learn-curriculum.ts';
import {
  closeTour,
  createTourStore,
  FIRST_LESSON_HREF,
  INITIAL_TOUR_STATE,
  INTRO_SCENARIO_HREF,
  opensByItself,
  readTourDismissal,
  rememberTourDismissal,
  SPOT_EDITOR_HREF,
  TOUR_DISMISSED_KEY,
  TOUR_FIRST_VISIT_PATH,
  TOUR_GUIDES,
  TOUR_INSET_PROPERTY,
  TOUR_STEPS,
  type TourAction,
  type TourGuideId,
  type TourState,
  type TourStorage,
  tourGuideFor,
  tourReducer,
  watchTourLayout,
} from '../src/lib/tour.ts';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

function memoryStorage(
  initial: Record<string, string> = {},
): TourStorage & { readonly data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  const store = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
  return Object.assign(() => store, { data });
}

const blocked: TourStorage = () => {
  throw new DOMException('The operation is insecure.', 'SecurityError');
};

const refusing: TourStorage = () => ({
  getItem: () => {
    throw new DOMException('denied', 'SecurityError');
  },
  setItem: () => {
    throw new DOMException('quota', 'QuotaExceededError');
  },
});

const run = (actions: readonly TourAction[], from: TourState = INITIAL_TOUR_STATE): TourState =>
  actions.reduce(tourReducer, from);

describe('it opens by itself on the Lab, at most once a page load', () => {
  it('opens on /lab when nothing has been stored', () => {
    assert.equal(opensByItself('/lab', readTourDismissal(memoryStorage()), false), true);
  });

  it('opens on /lab only, not on a scenario, the review page or the home page', () => {
    for (const path of ['/lab/fl-same-cards-under-the-gun', '/review', '/', '/play']) {
      assert.equal(opensByItself(path, 'not-dismissed', false), false, path);
    }
    assert.equal(TOUR_FIRST_VISIT_PATH, '/lab');
  });

  it('stays shut once skipped', () => {
    const storage = memoryStorage();
    assert.equal(rememberTourDismissal(storage), true);
    assert.equal(storage.data.get(TOUR_DISMISSED_KEY), '1');
    assert.equal(opensByItself('/lab', readTourDismissal(storage), false), false);
  });

  it('Skip and Close are remembered; Escape puts it away for now, so a later load opens it again', () => {
    for (const how of ['button', 'escape'] as const) {
      const storage = memoryStorage();
      const store = createTourStore();
      store.dispatch({ type: 'open-first-visit' });
      closeTour(store, storage, how);
      assert.equal(store.getSnapshot().open, false, `${how} closes it`);
      assert.equal(storage.data.has(TOUR_DISMISSED_KEY), how === 'button', `${how} and the key`);
      // The next load of /lab is a fresh page: nothing has settled it yet.
      assert.equal(opensByItself('/lab', readTourDismissal(storage), false), how === 'escape', how);
    }
  });

  it('opens at most once in a page load, even when the skip could not be stored', () => {
    const skipped = run([{ type: 'open-first-visit' }, { type: 'close' }]);
    assert.equal(skipped.open, false);
    assert.equal(opensByItself('/lab', 'not-dismissed', skipped.settled), false);
    assert.equal(run([{ type: 'open-first-visit' }], skipped).open, false);
  });

  it('does not open by itself over a link to a fragment, which it would push off a phone screen', () => {
    assert.equal(opensByItself('/lab', 'not-dismissed', false, true), false);
  });

  it('closes, unanswered, when the reader leaves the Lab without using it', () => {
    const left = run([{ type: 'open-first-visit' }, { type: 'navigated', pathname: '/play' }]);
    assert.equal(left.open, false);
    assert.equal(left.settled, true);
    const used = run([
      { type: 'open-first-visit' },
      { type: 'show', step: 'pick-scenario', awaiting: null },
      { type: 'navigated', pathname: '/play' },
    ]);
    assert.equal(used.open, true);
    const asked = run([
      { type: 'open-from-button', pathname: '/lab' },
      { type: 'navigated', pathname: '/play' },
    ]);
    assert.equal(asked.open, true);
  });

  it('a first visit opens compact with the steps hidden, and showing them reveals them', () => {
    const opened = run([{ type: 'open-first-visit' }]);
    assert.equal(opened.open, true);
    assert.equal(opened.compact, true);
    assert.equal(opened.stepsExpanded, false);
    const revealed = tourReducer(opened, { type: 'set-steps-expanded', expanded: true });
    assert.equal(revealed.compact, true);
    assert.equal(revealed.stepsExpanded, true);
    const hidden = tourReducer(revealed, { type: 'set-steps-expanded', expanded: false });
    assert.equal(hidden.compact, true);
    assert.equal(hidden.stepsExpanded, false);
  });

  it('a first visit is compact at every width, and one opened from "How to use" is not', () => {
    // The full guide covered the first row of scenarios at 834 and 1440, the page it is there to explain.
    assert.equal(run([{ type: 'open-first-visit' }]).compact, true);
    assert.equal(run([{ type: 'open-from-button', pathname: '/lab' }]).compact, false);
    const reopened = run([
      { type: 'open-first-visit' },
      { type: 'close' },
      { type: 'open-from-button', pathname: '/lab' },
    ]);
    assert.equal(reopened.compact, false);
    assert.equal(reopened.stepsExpanded, false);
  });

  it('"How to use" during a compact first visit shows the steps without unmounting the toggle', () => {
    const asked = run([{ type: 'open-first-visit' }, { type: 'open-from-button', pathname: '/lab' }]);
    assert.equal(asked.compact, true);
    assert.equal(asked.stepsExpanded, true);
  });

  it('close resets compactness and whether the steps were expanded', () => {
    const closed = run([
      { type: 'open-first-visit' },
      { type: 'set-steps-expanded', expanded: true },
      { type: 'close' },
    ]);
    assert.equal(closed.open, false);
    assert.equal(closed.compact, false);
    assert.equal(closed.stepsExpanded, false);
  });

  it('no action changes compactness while the guide stays open', () => {
    const opened = run([
      { type: 'open-first-visit' },
      { type: 'show', step: 'pick-scenario', awaiting: null },
    ]);
    assert.equal(opened.compact, true);
    const step = 'pick-scenario' as const;
    // One of every action. `close` is the reset, covered above, so it is not a change while open.
    const samples = {
      'open-first-visit': { type: 'open-first-visit' },
      'open-from-button': { type: 'open-from-button', pathname: '/lab' },
      close: { type: 'close' },
      'set-steps-expanded': { type: 'set-steps-expanded', expanded: true },
      show: { type: 'show', step, awaiting: '/review' },
      found: { type: 'found', step },
      missing: { type: 'missing', step },
      navigated: { type: 'navigated', pathname: '/play' },
    } as const satisfies Record<TourAction['type'], TourAction>;
    const staying = Object.values(samples).filter((action) => action.type !== 'close');
    assert.equal(staying.length, Object.keys(samples).length - 1, 'an action was dropped from the check');
    for (const action of staying) {
      const next = tourReducer(opened, action);
      assert.equal(next.open, true, action.type);
      assert.equal(next.compact, opened.compact, action.type);
    }
  });

  it('does not take focus when it opens by itself', () => {
    const opened = run([{ type: 'open-first-visit' }]);
    assert.equal(opened.open, true);
    assert.equal(opened.focusRequest, 0);
    assert.equal(opened.opener, 'first-visit');
  });
});

describe('a storage that throws', () => {
  it('reads as unreadable, whether the getter or the read throws, and never throws itself', () => {
    assert.equal(readTourDismissal(blocked), 'unreadable');
    assert.equal(readTourDismissal(refusing), 'unreadable');
  });

  it('keeps the tour shut rather than open it on every load', () => {
    assert.equal(opensByItself('/lab', 'unreadable', false), false);
  });

  it('refuses the write quietly, so closing still closes', () => {
    assert.equal(rememberTourDismissal(blocked), false);
    assert.equal(rememberTourDismissal(refusing), false);
    assert.equal(run([{ type: 'open-from-button', pathname: '/lab' }, { type: 'close' }]).open, false);
  });

  it('NEGATIVE CONTROL: a reader without the try lets the exception out', () => {
    const naive = (storage: TourStorage): string | null => storage().getItem(TOUR_DISMISSED_KEY);
    assert.throws(() => naive(blocked));
  });
});

describe('skip, reopen and show', () => {
  it('reopens from "How to use" after a skip, takes focus, and offers Close rather than Skip', () => {
    const reopened = run([
      { type: 'open-first-visit' },
      { type: 'close' },
      { type: 'open-from-button', pathname: '/lab' },
    ]);
    assert.equal(reopened.open, true);
    assert.equal(reopened.opener, 'button');
    assert.equal(reopened.focusRequest, 1);
  });

  it('takes focus again when "How to use" is pressed while it is already open', () => {
    const twice = run([
      { type: 'open-from-button', pathname: '/lab' },
      { type: 'open-from-button', pathname: '/lab' },
    ]);
    assert.equal(twice.open, true);
    assert.equal(twice.focusRequest, 2);
  });

  it('keeps the step through the navigation "Show me" started, and drops it for any other', () => {
    const going = run([
      { type: 'open-from-button', pathname: '/lab' },
      { type: 'show', step: 'review', awaiting: '/review' },
    ]);
    assert.equal(run([{ type: 'navigated', pathname: '/review' }], going).step, 'review');
    assert.equal(run([{ type: 'navigated', pathname: '/review' }], going).awaiting, null);
    assert.equal(run([{ type: 'navigated', pathname: '/learn' }], going).step, null);
  });

  it('says a step is missing, and ignores a report about a step no longer shown', () => {
    const shown = run([{ type: 'show', step: 'run', awaiting: null }]);
    assert.equal(run([{ type: 'missing', step: 'run' }], shown).found, 'missing');
    assert.equal(run([{ type: 'found', step: 'review' }], shown).found, null);
  });

  it('counts each "Show me", so showing the same step again reveals it again', () => {
    const once = run([{ type: 'show', step: 'pick-scenario', awaiting: null }]);
    const again = run([{ type: 'show', step: 'pick-scenario', awaiting: null }], once);
    assert.notEqual(once.shown, again.shown);
  });

  it('tells subscribers about a change and only about a change', () => {
    const store = createTourStore();
    let calls = 0;
    const unsubscribe = store.subscribe(() => {
      calls += 1;
    });
    store.dispatch({ type: 'open-first-visit' });
    store.dispatch({ type: 'open-first-visit' });
    unsubscribe();
    store.dispatch({ type: 'close' });
    assert.equal(calls, 1);
  });
});

describe('the steps', () => {
  it('give each page its own guide, in the order the owner named', () => {
    const ids = (guide: TourGuideId): string[] => TOUR_GUIDES[guide].map((step) => step.id);
    assert.deepEqual(ids('path'), ['learn', 'try', 'play', 'review']);
    assert.deepEqual(ids('table'), ['hole-cards', 'board', 'price', 'actions', 'coach']);
    assert.deepEqual(ids('lab-index'), ['pick-scenario', 'situation', 'choose', 'why']);
    assert.deepEqual(ids('lab'), ['situation', 'choose', 'why']);
    assert.deepEqual(ids('spot-editor'), ['hand-board', 'run', 'result']);
    for (const steps of Object.values(TOUR_GUIDES)) assert.ok(steps.length >= 3 && steps.length <= 5);
  });

  it('picks the guide from the page', () => {
    const cases: Record<string, TourGuideId> = {
      '/': 'path',
      '/learn': 'path',
      '/learn/pot-odds': 'path',
      '/review': 'path',
      '/record': 'path',
      '/play': 'table',
      '/lab': 'lab-index',
      '/lab/fl-same-cards-under-the-gun': 'lab',
      '/lab/spots': 'lab-index',
      '/lab/spots/edit': 'spot-editor',
      '/laboratory': 'path',
    };
    for (const [path, guide] of Object.entries(cases)) assert.equal(tourGuideFor(path), guide, path);
    assert.equal(tourGuideFor(SPOT_EDITOR_HREF), 'spot-editor');
  });

  it('opens on the guide for its page, keeps it through "Show me", and follows the reader elsewhere', () => {
    assert.equal(run([{ type: 'open-first-visit' }]).guide, 'lab-index');
    const home = run([{ type: 'open-from-button', pathname: '/' }]);
    assert.equal(home.guide, 'path');
    const going = run([{ type: 'show', step: 'try', awaiting: INTRO_SCENARIO_HREF }], home);
    const arrived = run([{ type: 'navigated', pathname: INTRO_SCENARIO_HREF }], going);
    assert.equal(arrived.guide, 'path', 'a "Show me" trip keeps the steps it was shown from');
    assert.equal(arrived.step, 'try');
    assert.equal(run([{ type: 'navigated', pathname: '/play' }], arrived).guide, 'table');
    assert.equal(run([{ type: 'open-from-button', pathname: '/play' }], home).guide, 'path');
    assert.equal(
      run([{ type: 'close' }, { type: 'open-from-button', pathname: '/play' }], home).guide,
      'table',
    );
  });

  // Every scenario step pointed at the Intro scenario, so "Read why" before choosing left the page.
  it('never leave a scenario page, and send the Lab list to the Intro scenario', () => {
    for (const step of TOUR_GUIDES.lab) assert.equal(step.href, null, step.id);
    for (const step of TOUR_GUIDES['lab-index'].slice(1))
      assert.equal(step.href, INTRO_SCENARIO_HREF, step.id);
    const ids = TOUR_STEPS.map((step) => step.id);
    assert.equal(new Set(ids).size, ids.length, 'a step id is listed twice');
  });

  it('send the path to lesson 1 and to an Intro scenario', () => {
    const first = firstLesson(lessonsInReadingOrder());
    assert.ok(first !== null);
    assert.equal(FIRST_LESSON_HREF, `/learn/${first.id}`);
    const intro = scenarios().find((scenario) => `/lab/${scenario.id}` === INTRO_SCENARIO_HREF);
    assert.equal(intro?.difficulty, 'intro', `${INTRO_SCENARIO_HREF} is not an Intro scenario`);
  });

  for (const step of TOUR_STEPS) {
    it(`"${step.title}" says one plain sentence, and one when its part is missing`, () => {
      assert.deepEqual(tipSentenceProblems({ term: step.title, text: step.text }), []);
      assert.deepEqual(tipSentenceProblems({ term: step.title, text: step.missing }), []);
    });
  }

  it('each has an outline rule on its own target, so a shown part is marked', () => {
    const css = read('../src/styles/tour.css');
    assert.ok(TOUR_STEPS.length >= 15, `only ${TOUR_STEPS.length} step(s) read`);
    for (const step of TOUR_STEPS) {
      const rule = `:root[data-tour-showing="${step.id}"] ${step.target}`;
      assert.ok(css.includes(rule), `no outline for ${step.id}`);
    }
  });

  /* The list is 3,137px tall at 1440, so its frame ran off screen with no bottom and singled nothing out. */
  it('outlines the first row of scenarios rather than the whole list (REGRESSION)', () => {
    const css = read('../src/styles/tour.css').replace(/\/\*[\s\S]*?\*\//gu, '');
    const list = ':root[data-tour-showing="pick-scenario"] [data-tour="pick-scenario"]';
    assert.doesNotMatch(css, /\[data-tour="pick-scenario"\]\s*[,{]/u, 'the list itself is outlined');
    assert.ok(css.includes(`${list} > :nth-child(-n + 3),`), 'no outline on the first three cards');
    // A row is one card on a phone and two from 600px, as `.prl-span-4` lays them out.
    const hidden = (query: string, child: string): boolean =>
      new RegExp(
        `@media \\(${query}\\) \\{\\s*${list.replace(/[[\]()]/gu, '\\$&')} > ${child.replace(/[()+]/gu, '\\$&')} \\{\\s*outline: none;`,
        'u',
      ).test(css);
    assert.ok(hidden('width < 56\\.25em', ':nth-child(3)'), 'a third card is marked below 900px');
    assert.ok(hidden('width < 37\\.5em', ':nth-child(2)'), 'a second card is marked on a phone');
  });

  // Each target is a class or a `data-tour` mark that a page draws, so a rename there fails here.
  it('finds every target in the source of the page that draws it', () => {
    const where: Record<string, readonly string[]> = {
      '[data-tour="pick-scenario"]': ['../src/app/lab/page.tsx'],
      '[data-tour="review"]': ['../src/app/review/page.tsx'],
      '[data-tour="learn"]': ['../src/app/learn/page.tsx', '../src/app/learn/[lessonId]/page.tsx'],
      '[data-tour="hole-cards"]': ['../src/components/TableStage.tsx'],
      '[data-tour="coach"]': ['../src/components/TableStage.tsx'],
      '[data-tour="hand-board"]': ['../src/components/SpotEditor.tsx'],
      '[data-tour="run"]': ['../src/components/SpotEditor.tsx'],
      '[data-tour="result"]': ['../src/components/SpotEditor.tsx'],
      '.prl-play__controls': ['../src/app/play/LiveTable.tsx'],
      '.prl-play': ['../src/app/play/page.tsx'],
      '.prl-table__board': ['../../../packages/ui/src/components/PokerTable.tsx'],
      '.prl-table': ['../../../packages/ui/src/components/PokerTable.tsx'],
      '.prl-action-bar__price': ['../../../packages/ui/src/components/ActionBar.tsx'],
      '.prl-action-bar__actions': ['../../../packages/ui/src/components/ActionBar.tsx'],
      '.prl-stage__spot': ['../src/components/ScenarioStage.tsx'],
      '.prl-stage__reveal': ['../src/components/ScenarioStage.tsx'],
      '.prl-stage__half': ['../src/components/ScenarioStage.tsx'],
      '.prl-stage': ['../src/components/ScenarioStage.tsx'],
    };
    const marks = (selector: string): string[] =>
      [...selector.matchAll(/\[data-tour="[a-z-]+"\]|\.prl-[a-z_-]+/gu)].map((match) => match[0]);
    let checked = 0;
    for (const step of TOUR_STEPS) {
      for (const mark of marks(step.target)) {
        const files = where[mark];
        assert.ok(files !== undefined, `${step.id}: no source listed for ${mark}`);
        for (const file of files) {
          const source = read(file);
          const value = /^\[data-tour="([a-z-]+)"\]$/u.exec(mark)?.[1];
          const found =
            value === undefined
              ? new RegExp(`["'\` ]${mark.slice(1)}["'\` ]`, 'u').test(source)
              : source.includes(`data-tour="${value}"`) || source.includes(`? '${value}' : undefined`);
          assert.ok(found, `${step.id}: ${mark} is not in ${file}`);
          checked += 1;
        }
      }
    }
    assert.ok(checked >= 20, `only ${checked} target(s) checked`);
  });
});

const PANEL = read('../src/components/GuidedTour.tsx')
  .split('\n')
  .filter((line) => !/^\s*(?:\*|\/\/|\/\*|\{\/\*)/u.test(line))
  .join('\n');
const CSS = read('../src/styles/tour.css').replace(/\/\*[\s\S]*?\*\//gu, '');

function tourLayout() {
  const steps = {} as Element;
  const scrollport = (firstElementChild: Element | null) => {
    const attributes = new Set<string>();
    return Object.assign(new EventTarget(), {
      firstElementChild,
      clientHeight: 100,
      scrollHeight: 180,
      scrollTop: 0,
      hasAttribute: (name: string) => attributes.has(name),
      toggleAttribute: (name: string, force: boolean) => {
        if (force) attributes.add(name);
        else attributes.delete(name);
        return force;
      },
    });
  };
  const panel = scrollport(null);
  const body = scrollport(steps);
  let overflowY = 'hidden';
  let resize: (() => void) | undefined;
  const observed = new Set<Element>();
  const view = Object.assign(new EventTarget(), {
    // As in tour.css: whichever of the panel and the body scrolls, the other does not.
    getComputedStyle: (element: Element) =>
      ({
        overflowY: element === panel ? overflowY : overflowY === 'auto' ? 'visible' : 'auto',
      }) as CSSStyleDeclaration,
    ResizeObserver: class {
      constructor(notify: ResizeObserverCallback) {
        resize = () => notify([], this);
      }
      observe(target: Element) {
        observed.add(target);
      }
      unobserve(target: Element) {
        observed.delete(target);
      }
      disconnect() {
        observed.clear();
      }
    },
  });
  let insetMeasures = 0;
  const measureInset = () => {
    insetMeasures += 1;
  };
  const layout = watchTourLayout(
    panel as unknown as HTMLElement,
    body as unknown as HTMLElement,
    measureInset,
    view,
  );
  return {
    panel,
    body,
    insetMeasures: () => insetMeasures,
    cue: () => [panel, body].map((element) => element.hasAttribute('data-scroll-cue')),
    switchToPanel: () => {
      overflowY = 'auto';
      view.dispatchEvent(new Event('resize'));
    },
    resizeSteps: (scrollHeight: number) => {
      body.scrollHeight = scrollHeight;
      if (observed.has(steps)) resize?.();
    },
    resizeBox: (box: 'panel' | 'body') => {
      if (observed.has((box === 'panel' ? panel : body) as unknown as Element)) resize?.();
    },
    disconnect: layout.disconnect,
  };
}

describe('the tour scroll cue', () => {
  it('marks only the scroller with more steps, and clears that mark at the scroll end', () => {
    const layout = tourLayout();
    assert.deepEqual(layout.cue(), [false, true], 'only the body scrolls in a tall viewport');
    layout.body.scrollTop = 79;
    layout.body.dispatchEvent(new Event('scroll'));
    assert.deepEqual(layout.cue(), [false, false], 'one pixel left is the scroll end');

    layout.switchToPanel();
    assert.deepEqual(layout.cue(), [true, false], 'only the panel scrolls in a short viewport');
    layout.panel.scrollTop = 80;
    layout.panel.dispatchEvent(new Event('scroll'));
    assert.deepEqual(layout.cue(), [false, false]);
    layout.disconnect();
  });

  it('remeasures when the steps grow inside an unchanged scrollport', () => {
    const layout = tourLayout();
    layout.body.scrollTop = 80;
    layout.body.dispatchEvent(new Event('scroll'));
    assert.deepEqual(layout.cue(), [false, false]);

    layout.resizeSteps(220);
    assert.deepEqual(layout.cue(), [false, true]);
    assert.equal(layout.insetMeasures(), 2, 'measure the inset once on mount and once on resize');

    layout.disconnect();
    layout.resizeSteps(170);
    assert.deepEqual(layout.cue(), [false, true], 'a detached tour no longer responds to resizes');
    assert.equal(layout.insetMeasures(), 2);
  });

  it('remeasures when the panel or the body itself is resized', () => {
    const layout = tourLayout();
    layout.resizeBox('panel');
    assert.equal(layout.insetMeasures(), 2, 'a panel resize remeasures');
    layout.resizeBox('body');
    assert.equal(layout.insetMeasures(), 3, 'a body resize remeasures');
    layout.disconnect();
  });

  it('draws each cue at the scroll edge without intercepting clicks', () => {
    for (const scroller of ['.prl-tour', '.prl-tour__body']) {
      const cue = declarationsOf(withMedia(CSS), `${scroller}[data-scroll-cue]::after`);
      assert.equal(cue.get('position'), 'sticky');
      assert.equal(cue.get('pointer-events'), 'none');
    }
  });
});

/** The declarations of `.prl-tour` itself, the panel. */
const panelRule = (css: string): string => /(?:^|\n)\.prl-tour\s*\{([^}]*)\}/u.exec(css)?.[1] ?? '';

/** The declarations of one rule, by its exact selector. */
const ruleOf = (css: string, selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`, 'u').exec(css)?.[1] ?? '';
};

describe('the panel moves nothing and traps nothing (read from the source)', () => {
  it('does not size its first-visit form by the window', () => {
    assert.match(PANEL, /dispatch\(\{ type: 'open-first-visit' \}\)/u);
    assert.doesNotMatch(PANEL, /matchMedia/u);
  });

  it('is fixed to the bottom of the window, out of the flow, so opening it shifts nothing', () => {
    const rule = panelRule(CSS);
    assert.ok(rule.length > 0, 'no .prl-tour rule was read');
    assert.match(rule, /position: fixed;/u);
    assert.match(rule, /inset-block-end: /u);
    assert.doesNotMatch(rule, /margin-block/u, 'a margin would mean it still sat in the flow');
  });

  it('is at most half the window, and past that its steps scroll while the title and Skip stay', () => {
    assert.match(panelRule(CSS), /--prl-tour-max-height: 50dvh;/u);
    assert.match(panelRule(CSS), /max-block-size: min\(\s*var\(--prl-tour-max-height\),/u);
    assert.match(panelRule(CSS), /calc\(100dvh - var\(--prl-sticky-header-h\) - var\(--prl-target-min\) - /u);
    const body = ruleOf(CSS, '.prl-tour__body');
    assert.match(body, /overflow-y: auto;/u);
    assert.match(body, /min-block-size: 0;/u);
    assert.match(PANEL, /<div className="prl-tour__body">\{stepList\}<\/div>/u);
  });

  it('caps the expanded phone Lab tour at 40svh and deepens its scroll cue', () => {
    const phone = withMedia(CSS, '(width < 37.5em)');
    const rule = declarationsOf(phone, ':root:has(.prl-lab-page) .prl-tour:has(.prl-tour__body)');
    assert.equal(rule.get('--prl-tour-max-height'), '40svh');
    assert.equal(rule.get('--prl-tour-cue-size'), 'var(--prl-space-10)');
  });

  it('keeps its height as room below every scroll target and the page, and gives it back on close', () => {
    assert.equal(TOUR_INSET_PROPERTY, '--prl-tour-inset');
    assert.match(
      ruleOf(CSS, ':root:has(.prl-tour):not(:has(.prl-play))'),
      /scroll-padding-block-end: calc\(var\(--prl-tour-inset, 0px\) \+ /u,
    );
    assert.match(
      ruleOf(CSS, 'body:has(.prl-tour):not(:has(.prl-play))'),
      /padding-block-end: var\(--prl-tour-inset, 0px\);/u,
    );
    assert.match(PANEL, /root\.style\.setProperty\(TOUR_INSET_PROPERTY, /u);
    assert.match(PANEL, /watchTourLayout\(panel, body,/u);
    assert.match(
      PANEL,
      /root\.style\.removeProperty\(TOUR_INSET_PROPERTY\);\n {4}\};\n {2}\}, \[open, showSteps\]\);/u,
    );
  });

  it('in a window short of text lines scrolls as a whole, and in a very short one goes back in flow', () => {
    const media = (query: string): string => {
      const start = CSS.indexOf(`@media (${query}) {`);
      assert.ok(start >= 0, `no @media (${query})`);
      return CSS.slice(start, CSS.indexOf('\n}\n', start));
    };
    assert.match(ruleOf(media('height < 30em'), '  .prl-tour'), /overflow-y: auto;/u);
    assert.match(ruleOf(media('height < 30em'), '  .prl-tour__body'), /flex-shrink: 0;/u);
    assert.match(ruleOf(media('height < 18em'), '  .prl-tour'), /position: static;/u);
  });

  it('stays in the flow on /play, whose own controls are pinned to the bottom of the window', () => {
    assert.match(ruleOf(CSS, ':root:has(.prl-play) .prl-tour'), /position: static;/u);
    assert.match(PANEL, /getComputedStyle\(panel\)\.position !== 'fixed'/u);
    // Open across a navigation at the same size, so the route change itself re-measures.
    assert.match(PANEL, /type: 'navigated', pathname \}\);\n {6}measureInset\.current\?\.\(\);/u);
    assert.match(PANEL, /measureInset\.current = measure;/u);
  });

  it('handles Escape on the panel, not the document, and has no focus trap', () => {
    assert.match(PANEL, /onKeyDown=\{onKeyDown\}/u);
    assert.match(PANEL, /event\.key !== 'Escape'/u);
    assert.match(PANEL, /close\('escape'\)/u, 'Escape closes without recording an answer');
    assert.match(PANEL, /onClick=\{\(\) => close\('button'\)\}/u, 'Skip and Close record it');
    assert.doesNotMatch(PANEL, /document\.addEventListener\('keydown'/u);
    assert.doesNotMatch(PANEL, /aria-modal|inert/u);
  });

  it('sends focus back to "How to use" on close, without scrolling the sticky header', () => {
    assert.match(PANEL, /focusReturnTarget\(\)\?\.focus\(\{ preventScroll: true \}\)/u);
    assert.match(read('../src/components/TourButton.tsx'), /data-tour-opener=""/u);
  });

  it('renders nothing while closed, so the server render is the page alone', () => {
    assert.match(PANEL, /if \(!state\.open\) return null;/u);
  });

  it('is reachable from the header and from the phone menu', () => {
    assert.match(read('../src/components/SiteHeader.tsx'), /<TourButton \/>/u);
    assert.match(read('../src/components/MobileNav.tsx'), /<TourButton beforeOpen=\{close\} \/>/u);
  });
});

// The menu sheet stacks inside the header, so a panel level with the header painted over the sheet's foot.
describe('the panel’s stacking', () => {
  const blocks = (selector: string): string[] =>
    [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/gu)]
      .filter((match) => match[1]?.trim() === selector)
      .map((match) => match[2] ?? '');

  it('sits below the header, so an open menu sheet covers it', () => {
    const [fixed] = blocks('.prl-tour');
    assert.match(fixed ?? '', /position: fixed;/u);
    assert.match(fixed ?? '', /z-index: var\(--prl-z-sticky\);/u);
  });

  it('drops its z-index wherever it goes back into the flow, so it scrolls under the header', () => {
    const inFlow = [...blocks(':root:has(.prl-play) .prl-tour'), ...blocks('.prl-tour')].filter((body) =>
      /position: static;/u.test(body),
    );
    assert.equal(inFlow.length, 2, 'expected the /play and the short-window rules');
    for (const body of inFlow) assert.match(body, /z-index: auto;/u);
  });
});

// Show steps on a row under the title made the first-visit dock 121px tall, over the Lab's filters at 390.
describe('the first-visit head', () => {
  it('puts Show steps in the head, between the title and Skip, so the three share a row', () => {
    const start = PANEL.indexOf('<div className="prl-tour__head">');
    const head = PANEL.slice(start, PANEL.indexOf('\n      </div>', start));
    assert.ok(start >= 0 && head.length > 0, 'no head was read');
    const reveal = head.indexOf('className="prl-tour__reveal"');
    assert.ok(reveal > head.indexOf('prl-tour__title'), 'Show steps is not in the head after the title');
    assert.ok(reveal < head.indexOf('prl-tour__close'), 'Show steps does not come before Skip');
    assert.equal(PANEL.split('className="prl-tour__reveal"').length, 2, 'one Show steps, in one place');
  });

  // Two flex items, Skip wrapped alone under Show steps from 341 to 361px and kept the dock 121px tall.
  it('wraps Show steps and Skip as one item, so Skip never takes a line of its own', () => {
    const start = PANEL.indexOf('<div className="prl-tour__head">');
    const head = PANEL.slice(start, PANEL.indexOf('\n      </div>', start));
    const controls = head.indexOf('<div className="prl-tour__controls">');
    assert.ok(controls > head.indexOf('prl-tour__title'), 'no controls wrapper after the title');
    const end = head.indexOf('\n        </div>', controls);
    assert.ok(end > controls, 'the controls wrapper does not close inside the head');
    for (const control of ['prl-tour__reveal', 'prl-tour__close']) {
      const at = head.indexOf(control);
      assert.ok(at > controls && at < end, `${control} is not inside the controls wrapper`);
    }
    // The head's own children are the title and the wrapper, nothing else.
    const outside = head.slice(0, controls) + head.slice(end);
    assert.deepEqual(
      [...outside.matchAll(/<([a-z]+) className="([^"]+)"/gu)].map((match) => match[2]),
      ['prl-tour__head', 'prl-tour__title'],
    );
    const wrapper = declarationsOf(withMedia(CSS), '.prl-tour__controls');
    assert.equal(wrapper.get('display'), 'flex');
    assert.equal(wrapper.get('margin-inline-start'), 'auto');
    // Not `none`: at 300% text the pair is wider than a phone's head and has to wrap inside itself.
    assert.equal(wrapper.get('flex'), '0 1 auto');
    assert.equal(wrapper.get('flex-wrap'), 'wrap');
    // End-aligned, a Show steps wider than the head at 300% text on 320px overflowed off its left edge.
    assert.equal(wrapper.get('justify-content'), undefined);
  });

  it('lets the title give way to the two controls, and wraps only when it would fall under 9rem', () => {
    const head = declarationsOf(withMedia(CSS), '.prl-tour__head');
    assert.equal(head.get('flex-wrap'), 'wrap');
    const title = declarationsOf(withMedia(CSS), '.prl-tour__title');
    assert.equal(title.get('flex'), '1 1 9rem');
    // base.css caps every `p` at the reading measure, which stranded Show steps mid-row at 1440.
    assert.equal(title.get('max-inline-size'), 'none');
    for (const control of ['.prl-tour__reveal', '.prl-tour__close']) {
      assert.equal(declarationsOf(withMedia(CSS), control).get('flex'), 'none', control);
    }
    assert.equal(declarationsOf(withMedia(CSS), '.prl-tour__reveal').get('align-self'), undefined);
  });
});

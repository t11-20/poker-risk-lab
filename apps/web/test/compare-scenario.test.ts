/**
 * The Lab's "Compare this spot" link sends `?scenario=<id>`. The compare page must price that scenario,
 * show the spot the API says it priced, and never put the bundled sample spot under the scenario's name.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { scenarioById, scenarios } from '@prl/content';
import type { CompareProfilesResponse, ErrorCode } from '@prl/contracts';
import { positionLabels } from '@prl/poker-engine';
import type { Metadata } from 'next';
import type { ReactElement } from 'react';
import { ApiRequestError } from '../src/lib/api.ts';
import {
  decideScenarioComparison,
  parseCompareTarget,
  SCENARIO_UNAVAILABLE_SENTENCES,
  scenarioCaveats,
} from '../src/lib/compare-scenario.ts';
import type { CompareSituation, ComparisonOutcome } from '../src/lib/legends-data.ts';
import {
  type FetchCall,
  importPage,
  json,
  markup,
  outage,
  sessionAnswer,
  withRequest,
  withStubbedFetch,
} from './page-render.ts';

const PAGE = readFileSync(new URL('../src/app/legends/compare/page.tsx', import.meta.url), 'utf8');

const REAL_ID = 'fl-same-cards-on-the-button';

const SPOT = {
  heroCards: 'AhJc',
  board: '',
  pot: 15,
  toCall: 10,
  heroStack: 1000,
  opponentStack: 990,
  bigBlind: 10,
  street: 'preflop',
} as const;

function answer(spot: CompareProfilesResponse['spot']): CompareProfilesResponse {
  return {
    analysis: {} as CompareProfilesResponse['analysis'],
    entries: [],
    trials: 40,
    takeaway: 'takeaway',
    ...(spot === undefined ? {} : { spot }),
  };
}

function apiError(status: number, code: ErrorCode): ApiRequestError {
  return new ApiRequestError({ message: `${code} message`, status, code, requestId: 'req_test' });
}

describe('which scenario a compare link names', () => {
  it('keeps the bundled sample when no scenario is named', () => {
    assert.deepEqual(parseCompareTarget(undefined), { kind: 'sample' });
  });

  it('names the scenario for every id in the catalogue, hero’s chips in this street or not', () => {
    let named = 0;
    let heroIn = 0;
    for (const scenario of scenarios()) {
      const target = parseCompareTarget(scenario.id);
      assert.equal(target.kind, 'scenario', scenario.id);
      assert.equal('scenario' in target ? target.scenario.id : null, scenario.id);
      named += 1;
      const hero = scenario.seats.find((seat) => seat.isHero === true);
      if ((scenario.committedThisStreet?.[hero?.seat ?? -1] ?? 0) > 0) heroIn += 1;
    }
    assert.ok(named >= 30, `only ${named} scenario(s) read; a sweep of nothing is not a pass`);
    assert.ok(heroIn >= 1, 'no scenario with hero’s chips already in was reached');
  });

  for (const [shape, raw] of [
    ['empty', ''],
    ['upper case', 'FL-SAME-CARDS-ON-THE-BUTTON'],
    ['a path', '../lab'],
    ['spaces', 'fl same cards'],
    ['past the length bound', `a${'b'.repeat(80)}`],
    ['well formed but unknown', 'no-such-scenario'],
    // The Lab serves these only while the API is down and then offers no compare link, so nothing links here.
    ['a bundled Lab copy, outside the catalogue the API prices', 'flop-flush-draw-price'],
    ['repeated', [REAL_ID, REAL_ID]],
  ] as const) {
    it(`refuses an id that is ${shape}`, () => {
      assert.deepEqual(parseCompareTarget(raw as string | string[]), { kind: 'missing' });
    });
  }
});

describe('what the page shows for a named scenario', () => {
  it('shows the spot the answer says it priced', async () => {
    const asked: string[] = [];
    const decided = await decideScenarioComparison(REAL_ID, (id) => {
      asked.push(id);
      return Promise.resolve<ComparisonOutcome>({ kind: 'ok', data: answer(SPOT) });
    });
    assert.deepEqual(asked, [REAL_ID]);
    assert.equal(decided.state, 'live');
    assert.deepEqual(decided.state === 'live' ? decided.spot : null, SPOT);
  });

  it('does not show an answer that does not say which spot it priced', async () => {
    const decided = await decideScenarioComparison(REAL_ID, () =>
      Promise.resolve<ComparisonOutcome>({ kind: 'ok', data: answer(undefined) }),
    );
    assert.deepEqual(decided.state === 'unavailable' ? decided.cause : decided.state, 'unechoed');
  });

  for (const [cause, outcome] of [
    ['busy', { kind: 'busy' }],
    ['unreachable', { kind: 'unreachable' }],
  ] as const) {
    it(`says the scenario could not be compared when the service is ${cause}, and shows no sample`, async () => {
      const decided = await decideScenarioComparison(REAL_ID, () =>
        Promise.resolve<ComparisonOutcome>(outcome),
      );
      assert.equal(decided.state, 'unavailable');
      assert.equal(decided.state === 'unavailable' ? decided.cause : null, cause);
      assert.ok(
        !('comparison' in decided) && !('spot' in decided),
        'an unavailable scenario carries no spot',
      );
    });
  }

  it('gives each cause its own sentence, naming that cause and no other', () => {
    assert.deepEqual(SCENARIO_UNAVAILABLE_SENTENCES, {
      busy:
        'This scenario could not be compared now, because the comparison service is busy. ' +
        'Try again in about a minute.',
      unreachable:
        'This scenario could not be compared now, because the comparison service is not reachable.',
      unechoed:
        'This scenario could not be compared now, because the answer did not say which spot it priced.',
    });
  });

  it('leaves a 401 to the error boundary, since this route never asks for a session', async () => {
    await assert.rejects(
      decideScenarioComparison(REAL_ID, () =>
        Promise.resolve<ComparisonOutcome>({ kind: 'error', error: apiError(401, 'not_authenticated') }),
      ),
      (error: unknown) => error instanceof ApiRequestError && error.status === 401,
    );
  });

  it('turns the API’s 404 into the not-found page', async () => {
    const decided = await decideScenarioComparison(REAL_ID, () =>
      Promise.resolve<ComparisonOutcome>({ kind: 'error', error: apiError(404, 'content_not_found') }),
    );
    assert.deepEqual(decided, { state: 'missing' });
  });

  it('leaves any other refusal to the error boundary', async () => {
    await assert.rejects(
      decideScenarioComparison(REAL_ID, () =>
        Promise.resolve<ComparisonOutcome>({ kind: 'error', error: apiError(400, 'invalid_request') }),
      ),
      (error: unknown) => error instanceof ApiRequestError && error.status === 400,
    );
  });
});

describe('what the comparison changes about a scenario', () => {
  it('says a multiway scenario is played heads-up, and only for a multiway scenario', () => {
    let multiway = 0;
    let headsUp = 0;
    for (const scenario of scenarios()) {
      const stillIn = scenario.seats.filter((seat) => seat.isHero !== true && seat.folded !== true).length;
      const said = scenarioCaveats(scenario).some((caveat) => /plays it heads-up/u.test(caveat));
      assert.equal(said, stillIn > 1, scenario.id);
      if (stillIn > 1) multiway += 1;
      else headsUp += 1;
    }
    assert.ok(
      multiway >= 1 && headsUp >= 1,
      `multiway ${multiway}, heads-up ${headsUp}: both must be reached`,
    );
  });

  it('says the comparison plays from the button exactly when the scenario seats hero elsewhere', () => {
    // Which seat is the button comes from the engine's labels; the words come from the authored label.
    const words: Readonly<Record<string, string>> = {
      SB: 'the small blind',
      BB: 'the big blind',
      UTG: 'under the gun',
      HJ: 'the hijack',
      CO: 'the cutoff',
    };
    const offButton: string[] = [];
    const onButtonIds: string[] = [];
    for (const scenario of scenarios()) {
      const occupied = scenario.seats.map((seat) => seat.seat).sort((a, b) => a - b);
      const maxSeats = Math.max(2, Math.min(6, Math.max(...occupied) + 1));
      const hero = scenario.seats.find((seat) => seat.isHero === true);
      assert.ok(hero !== undefined, scenario.id);
      const label = positionLabels(scenario.buttonSeat, maxSeats, occupied).get(hero.seat);
      const onButton = label === 'BTN' || label === 'BTN/SB';
      const said = scenarioCaveats(scenario).filter((caveat) =>
        /^The comparison plays|what position changes/u.test(caveat),
      );
      if (onButton) {
        assert.deepEqual(said, [], scenario.id);
        onButtonIds.push(scenario.id);
        continue;
      }
      offButton.push(scenario.id);
      // The Lab's seat plate shows the engine's label, so the caveat must name that seat, not the authored one.
      assert.ok(label !== undefined, `${scenario.id}: the engine gave hero no position`);
      const where = words[label];
      assert.ok(where !== undefined, `${scenario.id}: no words for ${label}`);
      assert.deepEqual(
        said,
        [
          `The comparison plays this from the button, not from ${where}, so it cannot show what position ` +
            'changes here.',
        ],
        scenario.id,
      );
    }
    assert.ok(offButton.length >= 15, `only ${offButton.length} off-button scenario(s); a sweep of nothing`);
    assert.ok(offButton.includes('fl-same-cards-under-the-gun'), 'the position lesson was not reached');
    assert.ok(onButtonIds.includes('fl-same-cards-on-the-button'), 'its button twin was not reached');
  });

  it('names the authored seat, quoted, when the Lab cannot draw the table to name it', () => {
    const base = scenarioById('fl-same-cards-under-the-gun');
    assert.ok(base !== null);
    // No hole cards: the Lab draws no table, so there is no seat plate to agree with.
    const relabelled = {
      ...base,
      seats: base.seats.map((seat) => {
        if (seat.isHero !== true) return seat;
        const { holeCards: _dropped, ...rest } = seat;
        return { ...rest, label: 'Lojack' };
      }),
    };
    assert.ok(
      scenarioCaveats(relabelled).includes(
        "The comparison plays this from the button, not from this scenario's seat (Lojack), so it cannot " +
          'show what position changes here.',
      ),
    );
  });

  it('names the scenario’s own range or known hand as the one the maths does not use', () => {
    let exact = 0;
    for (const scenario of scenarios()) {
      const range = scenario.opponentRange;
      const named = range.kind === 'exact' ? range.cards : range.label;
      const said = scenarioCaveats(scenario).filter((caveat) => caveat.includes(`(${named})`));
      // Whole sentences, because "assumes X, not Y (named)" and "uses (named), not a range" share every word.
      const expected =
        range.kind === 'exact'
          ? 'The maths below assumes a range for the opponent, not the known hand this scenario gives them ' +
            `(${named}), so its figures can differ from the Lab's.`
          : `The maths below assumes its own range for the opponent, not this scenario's (${named}), ` +
            "so its figures can differ from the Lab's.";
      assert.deepEqual(said, [expected], scenario.id);
      if (range.kind === 'exact') exact += 1;
    }
    assert.ok(exact >= 1, 'no known-hand scenario was reached');
  });

  it('says the comparison lets the opponent fold, and only where the scenario says they never do', () => {
    let never = 0;
    let may = 0;
    for (const scenario of scenarios()) {
      const said = scenarioCaveats(scenario).filter((caveat) => /never folds/u.test(caveat));
      const neverFolds = scenario.wholeRangeContinues === true;
      // It names no direction: a hand that is ahead gains from being called, so folds cost it units.
      const expected =
        'In this scenario the opponent never folds. In the maths below they can, so the bet and raise ' +
        "figures here can differ from the Lab's.";
      assert.deepEqual(said, neverFolds ? [expected] : [], scenario.id);
      if (neverFolds) never += 1;
      else may += 1;
    }
    assert.ok(never >= 1 && may >= 1, `never ${never}, may ${may}: both must be reached`);
  });

  it('says the comparison can suggest a raise, and only where the scenario leaves raising out', () => {
    let leftOut = 0;
    let judged = 0;
    for (const scenario of scenarios()) {
      const said = scenarioCaveats(scenario).filter((caveat) => /leaves raising out/u.test(caveat));
      const aside = scenario.actionsSetAside?.includes('raise') === true;
      const expected =
        'This scenario leaves raising out. The maths below counts it, so it can suggest a raise.';
      assert.deepEqual(said, aside ? [expected] : [], scenario.id);
      if (aside) leftOut += 1;
      else judged += 1;
    }
    assert.ok(leftOut >= 1 && judged >= 1, `left out ${leftOut}, judged ${judged}: both must be reached`);
  });
});

type CompareProps = { searchParams: Promise<Record<string, string>> };
type ComparePage = {
  default: (props: CompareProps) => Promise<ReactElement>;
  generateMetadata: (props: CompareProps) => Promise<Metadata>;
};
const comparePage = await importPage<ComparePage>('../src/app/legends/compare/page.tsx');
const { COMPARE_FIXTURE } = await import('../src/fixtures/legends.ts');
const { COMPARE_SITUATION, requestComparison } = await import('../src/lib/legends-data.ts');

/** Differs from the sample spot in every field the page draws. */
const ECHOED: CompareSituation = {
  heroCards: 'QsTs',
  board: '9c 8d 3s 2c',
  pot: 345,
  toCall: 115,
  heroStack: 1234,
  opponentStack: 987,
  bigBlind: 10,
  street: 'turn',
};
const ECHOED_DRAWN = [
  'aria-label="queen of spades"',
  'aria-label="ten of spades"',
  'aria-label="nine of clubs"',
  'aria-label="eight of diamonds"',
  'aria-label="three of spades"',
  'aria-label="two of clubs"',
  '>Turn<',
  '>Pot 345 units<',
  '>115 units to call<',
  '>Your stack 1,234 units<',
  '>Their stack 987 units<',
];
const SAMPLE_DRAWN = [
  'aria-label="ace of hearts"',
  'aria-label="jack of hearts"',
  'aria-label="king of diamonds"',
  'aria-label="seven of hearts"',
  'aria-label="two of hearts"',
  '>Flop<',
  '>Pot 210 units<',
  '>180 units to call<',
  '>Your stack 700 units<',
];

type CompareAnswer = Response | Error;

interface Rendered {
  readonly html: string;
  readonly calls: readonly FetchCall[];
  readonly posts: readonly FetchCall[];
  readonly title: Metadata['title'];
}

function renderCompare(query: Record<string, string>, compare: () => CompareAnswer): Promise<Rendered> {
  return withStubbedFetch(
    (call) => {
      if (call.url.endsWith('/auth/session')) return sessionAnswer();
      if (call.url.endsWith('/legends/compare') && call.method === 'POST') return compare();
      return outage();
    },
    (calls) =>
      withRequest(async () => {
        const { title } = await comparePage.generateMetadata({ searchParams: Promise.resolve(query) });
        const html = markup(await comparePage.default({ searchParams: Promise.resolve(query) }));
        const posts = calls.filter((call) => call.url.endsWith('/legends/compare'));
        return { html, calls: [...calls], posts, title };
      }),
  );
}

/** "The situation" section, which is where the page draws the spot. Empty when it drew none. */
function situation(html: string): string {
  const start = html.indexOf('<h2>The situation</h2>');
  return start < 0 ? '' : html.slice(start, html.indexOf('</section>', start));
}

const live = (spot: CompareProfilesResponse['spot']): CompareAnswer =>
  json(200, spot === undefined ? COMPARE_FIXTURE : { ...COMPARE_FIXTURE, spot });

describe('what the comparison request carries', () => {
  for (const [shape, spot, expected] of [
    ['a scenario id, and no situation', { scenarioId: REAL_ID }, { scenarioId: REAL_ID }],
    [
      'the sample situation, and no scenario id',
      { situation: COMPARE_SITUATION },
      { situation: COMPARE_SITUATION },
    ],
  ] as const) {
    it(`sends ${shape}`, async () => {
      const posts = await withStubbedFetch(
        (call) => (call.url.endsWith('/auth/session') ? sessionAnswer() : live(ECHOED)),
        async (calls) => {
          await requestComparison(spot, ['patient-technician', 'disciplined-specialist'], 'educational');
          return calls.filter((call) => call.method === 'POST');
        },
      );
      assert.equal(posts.length, 1);
      assert.deepEqual(posts[0]?.body, {
        ...expected,
        profileIds: ['patient-technician', 'disciplined-specialist'],
        difficulty: 'educational',
        trials: 40,
      });
    });
  }
});

describe('what the compare page draws', () => {
  const scenario = scenarioById(REAL_ID);
  assert.ok(scenario !== null, REAL_ID);
  const missingOpener = /<header class="prl-page-head">[\s\S]*?<h1[^>]*>Scenario not found<\/h1>/u;

  it('asks for the named scenario by id and draws the spot the answer says it priced', async () => {
    const { html, posts } = await renderCompare({ scenario: REAL_ID }, () => live(ECHOED));
    assert.equal(posts.length, 1, 'one comparison, of the scenario');
    const body = posts[0]?.body as Record<string, unknown>;
    assert.equal(body['scenarioId'], REAL_ID);
    assert.ok(!('situation' in body), 'a scenario comparison must not send the sample situation');
    const drawn = situation(html);
    assert.ok(drawn.length > 0, 'no situation was drawn');
    for (const part of ECHOED_DRAWN) assert.ok(drawn.includes(part), `the echoed spot is not drawn: ${part}`);
    for (const part of SAMPLE_DRAWN) assert.ok(!drawn.includes(part), `the sample spot is drawn: ${part}`);
    assert.ok(
      drawn.includes(`This is the Lab scenario <a href="/lab/${REAL_ID}">`),
      'the scenario is not named',
    );
    const caveats = scenarioCaveats(scenario);
    assert.ok(caveats.length >= 1, 'no caveat to look for');
    for (const caveat of caveats) {
      assert.ok(drawn.includes(`<p>${caveat.replaceAll("'", '&#x27;')}</p>`), `caveat not drawn: ${caveat}`);
    }
  });

  it('says a scenario off the button is compared from the button', async () => {
    const { html } = await renderCompare({ scenario: 'fl-same-cards-under-the-gun' }, () => live(ECHOED));
    assert.ok(
      situation(html).includes(
        '<p>The comparison plays this from the button, not from under the gun, so it cannot show what ' +
          'position changes here.</p>',
      ),
      'the position caveat is not drawn',
    );
    assert.ok(
      !situation((await renderCompare({ scenario: REAL_ID }, () => live(ECHOED))).html).includes(
        'plays this from the button',
      ),
    );
  });

  for (const [cause, compare, sentence] of [
    ['unreachable', outage, SCENARIO_UNAVAILABLE_SENTENCES.unreachable],
    [
      'busy',
      () => json(429, { error: { code: 'rate_limited', message: 'slow down', requestId: 'req_test' } }),
      SCENARIO_UNAVAILABLE_SENTENCES.busy,
    ],
    ['unechoed', () => live(undefined), SCENARIO_UNAVAILABLE_SENTENCES.unechoed],
  ] as const) {
    it(`draws no spot at all for a scenario the service could not compare (${cause})`, async () => {
      const { html, posts, title } = await renderCompare({ scenario: REAL_ID }, compare);
      assert.notEqual(title, 'Scenario not found', 'an outage was titled as a missing scenario');
      assert.equal(situation(html), '', 'a spot was drawn for a scenario that was not compared');
      assert.ok(!html.includes('prl-card-row'), 'cards were drawn for a scenario that was not compared');
      for (const part of SAMPLE_DRAWN) assert.ok(!html.includes(part), `the sample spot is drawn: ${part}`);
      assert.ok(html.includes(sentence), `the ${cause} sentence is missing`);
      assert.ok(html.includes(`href="/lab/${REAL_ID}"`), 'no way back to the scenario');
      assert.ok(
        posts.every((post) => !('situation' in (post.body as object))),
        'the page asked for the sample situation in place of the scenario',
      );
    });
  }

  it('keeps the bundled sample when no scenario is named', async () => {
    const { html, posts } = await renderCompare({}, () => live(COMPARE_SITUATION));
    assert.equal(posts.length, 1);
    const body = posts[0]?.body as Record<string, unknown>;
    assert.deepEqual(body['situation'], COMPARE_SITUATION);
    assert.ok(!('scenarioId' in body), 'the sample is not a scenario');
    const drawn = situation(html);
    for (const part of SAMPLE_DRAWN) assert.ok(drawn.includes(part), `the sample spot is not drawn: ${part}`);
    assert.ok(!drawn.includes('This is the Lab scenario'), 'the sample is named as a scenario');
  });

  it('compares a scenario with hero’s chips already in, and keeps it through both forms', async () => {
    const id = 'rk-high-spr-same-top-pair';
    const { html, posts } = await renderCompare({ scenario: id }, () => live(ECHOED));
    assert.equal(posts.length, 1, 'no comparison was requested for it');
    const body = posts[0]?.body as Record<string, unknown>;
    assert.equal(body['scenarioId'], id);
    const drawn = situation(html);
    for (const part of ECHOED_DRAWN) assert.ok(drawn.includes(part), `the echoed spot is not drawn: ${part}`);
    assert.ok(!html.includes('cannot be compared yet'), 'the page still refuses it');
    const carried = html.match(new RegExp(`<input[^>]*name="scenario"[^>]*value="${id}"`, 'gu')) ?? [];
    assert.equal(carried.length, 2, 'a form drops the scenario');
  });

  it('names the bars as sampled shares and the reasoning’s figure as the model weight (REGRESSION)', async () => {
    const { html } = await renderCompare({}, () => live(COMPARE_SITUATION));
    const bars = html.match(/Share of 40 sampled actions/gu) ?? [];
    assert.ok(bars.length >= 2, `${String(bars.length)} column(s) labelled; a sweep of nothing passes`);
    assert.equal((html.match(/Why, and what would change it</gu) ?? []).length, bars.length);
    assert.ok(!html.includes('Action mix over'), 'a bar still reads as a weight');
    assert.ok(html.includes('These are tendencies, not rules.'), 'the shares read as rules');
    assert.ok(html.includes('Treat shares closer than that as the same.'), 'the margin is not explained');
    // At 40 tries the margin is about 15 points, so no example may tell 46% from half.
    assert.ok(!html.includes('a little less often than not'), 'the example claims more than 40 tries show');
    assert.ok(!html.includes('slightly more often than not'));
  });

  it('says each style played the spot only where they did', async () => {
    const played = 'Each style played this spot 40 times.';
    assert.ok((await renderCompare({ scenario: REAL_ID }, () => live(ECHOED))).html.includes(played));
    assert.ok(!(await renderCompare({ scenario: REAL_ID }, outage)).html.includes(played));
  });

  it('renders the not-found body when the API does not know the scenario', async () => {
    const missing = () =>
      json(404, { error: { code: 'not_found', message: 'no such scenario', requestId: 'req_test' } });
    const { html, posts, title } = await renderCompare({ scenario: REAL_ID }, missing);
    assert.equal(posts.length, 1);
    assert.equal(title, 'Scenario not found');
    assert.match(html, missingOpener);
  });

  for (const raw of ['no-such-scenario', 'flop-flush-draw-price', 'FL-BAD']) {
    it(`renders the not-found body for ${raw} before fetching anything`, async () => {
      const { html, calls, title } = await renderCompare({ scenario: raw }, () => live(ECHOED));
      assert.deepEqual(calls, [], 'something was fetched for an id this build can refuse');
      assert.equal(title, 'Scenario not found');
      assert.match(html, missingOpener);
    });
  }

  it('carries the scenario through both forms, so changing a style keeps the spot', async () => {
    const { html } = await renderCompare({ scenario: REAL_ID }, () => live(ECHOED));
    const carried = html.match(new RegExp(`<input[^>]*name="scenario"[^>]*value="${REAL_ID}"`, 'gu')) ?? [];
    assert.equal(carried.length, 2, 'both the style form and the difficulty form carry the scenario');
  });
});

describe('the style limit is part of the group’s description', () => {
  it('points the fieldset at the "Pick two to five" note', () => {
    const id = /const PICKER_NOTE_ID = '([a-z-]+)';/u.exec(PAGE)?.[1];
    assert.ok(id !== undefined, 'PICKER_NOTE_ID has moved; this needs updating');
    assert.equal(PAGE.match(/<fieldset aria-describedby=\{PICKER_NOTE_ID\}>/gu)?.length, 1);
    const note = PAGE.indexOf('id={PICKER_NOTE_ID}>');
    assert.ok(note >= 0, 'the note has no id');
    assert.ok(
      PAGE.slice(note, note + 200).includes('Pick two to five'),
      'the id is on something other than the limit note',
    );
    assert.equal(PAGE.match(/id=\{PICKER_NOTE_ID\}/gu)?.length, 1, 'one note, not two');
  });
});

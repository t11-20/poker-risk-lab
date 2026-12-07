/**
 * The Lab's "Compare this spot" link sends `?scenario=<id>`. The compare page must price that scenario,
 * show the spot the API says it priced, and never put the bundled sample spot under the scenario's name.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { scenarios } from '@prl/content';
import type { CompareProfilesResponse, ErrorCode } from '@prl/contracts';
import { ApiRequestError } from '../src/lib/api.ts';
import {
  decideScenarioComparison,
  parseCompareTarget,
  SCENARIO_UNAVAILABLE_SENTENCES,
  scenarioCaveats,
} from '../src/lib/compare-scenario.ts';
import type { ComparisonOutcome } from '../src/lib/legends-data.ts';

const PAGE = readFileSync(new URL('../src/app/legends/compare/page.tsx', import.meta.url), 'utf8');
const LAB = readFileSync(new URL('../src/app/lab/[scenarioId]/page.tsx', import.meta.url), 'utf8');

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

  it('names the scenario for every id in the catalogue', () => {
    let named = 0;
    for (const scenario of scenarios()) {
      const target = parseCompareTarget(scenario.id);
      assert.equal(target.kind, 'scenario', scenario.id);
      assert.equal(target.kind === 'scenario' ? target.scenario.id : null, scenario.id);
      named += 1;
    }
    assert.ok(named >= 30, `only ${named} scenario(s) read; a sweep of nothing is not a pass`);
  });

  for (const [shape, raw] of [
    ['empty', ''],
    ['upper case', 'FL-SAME-CARDS-ON-THE-BUTTON'],
    ['a path', '../lab'],
    ['spaces', 'fl same cards'],
    ['past the length bound', `a${'b'.repeat(80)}`],
    ['well formed but unknown', 'no-such-scenario'],
    ['a Lab fixture id the API cannot price', 'flop-flush-draw-price'],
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
    ['busy', { kind: 'busy', detail: 'slow down' }],
    ['unreachable', { kind: 'unreachable', detail: 'connect ECONNREFUSED' }],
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
});

describe('the compare page is wired to the scenario', () => {
  it('is the page the Lab button links to', () => {
    // Biome's `noTemplateCurlyInString` refuses those two characters in a plain string, hence the helper.
    const hole = (expression: string): string => `\${${expression}}`;
    const href = `compareHref={\`/legends/compare?scenario=${hole('encodeURIComponent(scenario.id)')}\`}`;
    assert.ok(LAB.includes(href), 'the Lab button no longer links here with the scenario id');
    assert.match(PAGE, /parseCompareTarget\(query\[COMPARE_SCENARIO_PARAM\]\)/u);
  });

  it('decides the id before any fetch, and refuses an unknown id with the not-found body', () => {
    const parsed = PAGE.indexOf('parseCompareTarget(');
    const refused = PAGE.indexOf("if (target.kind === 'missing') return <NotFoundBody />;");
    const firstFetch = PAGE.indexOf('await loadLegendProfiles()');
    assert.ok(parsed >= 0 && refused > parsed, 'an unknown id is not refused');
    assert.ok(firstFetch > refused, 'the profile list is fetched before an unknown id is refused');
  });

  it('asks for the scenario by id, not for the sample situation', () => {
    assert.match(PAGE, /requestComparison\(\{ scenarioId \}, profileIds, difficulty\)/u);
    assert.match(PAGE, /spot: decided\.spot,/u);
  });

  it('never puts the sample spot in the scenario branch, whatever the comparison came to', () => {
    const start = PAGE.indexOf('const decided = await decideScenarioComparison(');
    const end = PAGE.indexOf('const notices = selectionNotices(');
    assert.ok(start >= 0 && end > start, 'the scenario branch has moved; this needs updating');
    const branch = PAGE.slice(start, end);
    for (const sample of [
      'COMPARE_SITUATION',
      'COMPARE_FIXTURE',
      'loadProfileComparison',
      'sampleReason: {',
    ]) {
      assert.ok(!branch.includes(sample), `the scenario branch reaches the sample: ${sample}`);
    }
    assert.match(branch, /comparison: null,\s*spot: null,/u, 'an uncompared scenario must carry no spot');
  });

  it('carries the scenario through both forms, so changing a style keeps the spot', () => {
    assert.match(PAGE, /\{ name: COMPARE_SCENARIO_PARAM, value: scenarioId \}/u);
    assert.match(
      PAGE,
      /<input key=\{field\.name\} name=\{field\.name\} type="hidden" value=\{field\.value\} \/>/u,
    );
    assert.match(
      PAGE,
      /hidden=\{\[\{ name: 'profiles', value: profileIds\.join\(','\) \}, \.\.\.carried\]\}/u,
    );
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

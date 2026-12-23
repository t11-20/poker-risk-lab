/**
 * The chip a reader sees for each verdict, rendered from real rows. Each has its own words and glyph,
 * because two of them share a tone.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { SCENARIO_ANALYSIS_SAMPLES, SCENARIO_ANALYSIS_SEED, scenarioById } from '@prl/content';
import { buildCoachReport } from '@prl/poker-math';
import type { ReactElement } from 'react';
import { type Consistency, judgeConsistency, type ScenarioAction } from '../src/lib/consistency.ts';
import { resultSentence } from '../src/lib/verdict-rule.ts';
import { coachInputFor } from './lab-coach-input.ts';
import { importPage, markup } from './page-render.ts';

type Server =
  | { state: 'pending' }
  | { state: 'unavailable' }
  | { state: 'live'; consistent: boolean; reasoning: string; recorded: boolean };

const { Verdict, VerdictChip } = await importPage<{
  Verdict(props: { judgement: Consistency; action: ScenarioAction; report: unknown }): ReactElement;
  VerdictChip(props: {
    judgement: Consistency;
    action: ScenarioAction;
    server: Server;
    beyondReason?: string | undefined;
  }): ReactElement;
}>('../src/components/ScenarioStage.tsx');

const PENDING: Server = { state: 'pending' };
const live = (consistent: boolean, recorded = true): Server => ({
  state: 'live',
  consistent,
  reasoning: '',
  recorded,
});

function choose(id: string, action: ScenarioAction, to?: number, judged = true) {
  const scenario = scenarioById(id);
  assert.ok(scenario !== null, `no scenario ${id}`);
  const report = buildCoachReport(
    coachInputFor(scenario, { samples: SCENARIO_ANALYSIS_SAMPLES, seed: SCENARIO_ANALYSIS_SEED }),
  );
  const { actionsSetAside, beyondTheCount, bigBlind } = scenario;
  const beyond = judged ? beyondTheCount : undefined;
  const judgement = judgeConsistency(report, action, to, bigBlind, actionsSetAside, beyond?.actions);
  const show = (server: Server) =>
    markup(VerdictChip({ judgement, action, server, beyondReason: beyond?.reason }));
  return { judgement, report, action, show };
}

function chip(html: string): string {
  const found =
    /data-tone="(\w+)"><span class="prl-chip__glyph" aria-hidden="true">(.)<\/span>([^<]+)</u.exec(html);
  assert.ok(found !== null, html);
  return found.slice(1).join(' ');
}
const notes = (html: string) =>
  [...html.matchAll(/<span class="prl-note">([^<]*)<\/span>/gu)].map((m) => m[1]);

const CONSISTENT = 'accent = Consistent with the analysis';
const CLOSE = 'info ≈ Close either way';
const NOT_THE_LINE = 'caution ≠ Not the line the analysis leans towards';
const NOT_JUDGED = 'info ? The chip count cannot judge this choice';
const SURVIVAL = 'rk-when-survival-outweighs-chip-ev';

describe('the chip says which verdict it is', () => {
  it('with its own words and glyph, before and after the server answers', () => {
    for (const [id, action, to, words] of [
      ['eq-flush-draw-turn-small-bet', 'call', undefined, CONSISTENT],
      ['fl-same-cards-under-the-gun', 'raise', 23, CLOSE],
      ['fl-same-cards-under-the-gun', 'call', undefined, NOT_THE_LINE],
      ['fl-same-cards-on-the-button', 'fold', undefined, NOT_THE_LINE],
      [SURVIVAL, 'fold', undefined, NOT_JUDGED],
      [SURVIVAL, 'call', undefined, NOT_JUDGED],
    ] as const) {
      const { judgement, show } = choose(id, action, to);
      assert.equal(chip(show(PENDING)), words, `${id} ${action}`);
      assert.equal(chip(show(live(judgement.consistent))), words, `${id} ${action}, from the server`);
    }
  });

  it('and never "close" for a verdict the server refused', () => {
    const { show } = choose('fl-same-cards-under-the-gun', 'raise', 23);
    assert.equal(chip(show(live(false))), NOT_THE_LINE);
  });
});

describe('the survival choice', () => {
  const NOTE =
    'In chips, calling is ahead by 4,092.8 units. This scenario folds for something the app does not count: ' +
    'what a finishing place is worth.';

  for (const action of ['fold', 'call'] as const) {
    it(`to ${action} is told why it is not judged, whatever the server said`, () => {
      const { show } = choose(SURVIVAL, action);
      assert.deepEqual(notes(show(live(false))), [NOTE], 'recorded, and no claim that a verdict was kept');
      for (const server of [PENDING, { state: 'unavailable' } as const, live(false, false)]) {
        const [first, second, ...rest] = notes(show(server));
        assert.equal(first, NOTE, server.state);
        assert.match(second ?? '', /^(?:Checking your action|Your decision could not|Nothing was recorded)/u);
        assert.deepEqual(rest, []);
      }
    });
  }

  it('is measured against nothing on the page, whichever side was picked', () => {
    for (const side of ['fold', 'call'] as const) {
      const { judgement, report, action } = choose(SURVIVAL, side);
      assert.equal(resultSentence(judgement, action, report), null);
      const html = markup(Verdict({ judgement, action, report }));
      assert.match(html, /Your action is worth/u);
      assert.match(html, /Counting chips only/u);
      assert.doesNotMatch(html, /One reading of this spot/u);
      assert.doesNotMatch(html, /Judged against|Distance from that|Allowance|verdict-rule/u);
    }
  });

  it('control: without the field it reads as a miss', () => {
    const { judgement, show } = choose(SURVIVAL, 'fold', undefined, false);
    assert.equal(judgement.pricing, 'priced');
    assert.equal(chip(show(live(false))), NOT_THE_LINE);
  });

  it('is passed its reason by the screen', () => {
    const stage = readFileSync(new URL('../src/components/ScenarioStage.tsx', import.meta.url), 'utf8');
    assert.match(stage, /beyondReason=\{scenario\.beyondTheCount\?\.reason\}/u);
    const compare = readFileSync(new URL('../src/app/legends/compare/page.tsx', import.meta.url), 'utf8');
    assert.match(compare, /<CoachPanel[^>]*uncounted=\{scenario\?\.beyondTheCount\?\.reason\}/u);
    assert.match(stage, /<CoachPanel[^>]*uncounted=\{scenario\.beyondTheCount\?\.reason\}/u);
  });
});

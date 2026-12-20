/**
 * `potOdds.summary` is what a reader sees under the price tiles, so every figure in it is read back
 * and held to the field the tile beside it prints, at the tile's one decimal place. The golden views
 * have no seat behind, no all-in for less and no call exactly at its price, so hand-built spots cover them.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { CoachReport } from '@prl/contracts';
import { parseCards } from '@prl/poker-engine';
import { buildCoachReport, summariseCoachReport } from '../src/coach.ts';
import { exactRange, parseRange } from '../src/ranges.ts';

const PINNED = JSON.parse(
  readFileSync(new URL('./fixtures/coach-views.json', import.meta.url), 'utf8'),
) as readonly { readonly name: string; readonly report: CoachReport }[];

const RIVER = {
  heroCards: parseCards('Kc Qh'),
  board: parseCards('Ks 9d 5c 2h 2s'),
  street: 'river' as const,
  heroCommittedThisStreet: 0,
  bigBlind: 10,
};

/** A overbets 90 into 60 and B, behind hero, still owes all of it (`coach-players-behind.test.ts`). */
const SEAT_BEHIND = buildCoachReport({
  ...RIVER,
  opponents: [
    { label: 'A', range: exactRange(parseCards('Jc Th')) },
    { label: 'B', range: parseRange('JJ,99,55', parseCards('Kc Qh Jc Th Ks 9d 5c 2h 2s')) },
  ],
  pot: 150,
  contestablePot: 150,
  toCall: 90,
  heroStack: 900,
  opponentStacks: [
    { behind: 810, committedThisStreet: 90 },
    { behind: 900, committedThisStreet: 0 },
  ],
});

/** A is all in for less, so the call goes into two pots (`coach-all-in-opponent.test.ts`). */
const POT_BY_POT = buildCoachReport({
  ...RIVER,
  opponents: [
    { label: 'A', range: exactRange(parseCards('As Ah')) },
    { label: 'B', range: exactRange(parseCards('Qc Qd')) },
  ],
  pot: 450,
  contestablePot: 450,
  toCall: 100,
  heroStack: 850,
  opponentStacks: [
    { behind: 0, committedThisStreet: 0, winnable: 150 },
    { behind: 750, committedThisStreet: 100, winnable: 450 },
  ],
});

/** Hero beats one of three hands, 1/3, and calls 50 into 100: 50 / 150, so right at break-even. */
const AT_THE_PRICE = buildCoachReport({
  ...RIVER,
  opponents: [
    {
      label: 'C',
      range: {
        notation: 'KdJd, AdKd, 9c9h',
        classes: [],
        combos: ['Kd Jd', 'Ad Kd', '9c 9h'].map((hand) => exactRange(parseCards(hand)).combos[0] ?? [0, 1]),
        fractionOfAllHands: 3 / 1326,
      },
    },
  ],
  pot: 100,
  contestablePot: 100,
  toCall: 50,
  heroStack: 500,
  opponentStacks: [{ behind: 450, committedThisStreet: 50 }],
});

const SPOTS: readonly (readonly [string, CoachReport])[] = [
  ...PINNED.map((pinned) => [pinned.name, pinned.report] as const),
  ['a seat behind still to match the bet', SEAT_BEHIND],
  ['an opponent all in for less', POT_BY_POT],
  ['a call exactly at its price', AT_THE_PRICE],
];

const tile = (fraction: number): string => (fraction * 100).toFixed(1);

/** The figures a reader is told, each against the field it states. Throws on a summary it cannot read. */
function figuresOf(report: CoachReport): readonly (readonly [string, string, string])[] {
  const { potOdds } = report;
  const summary = potOdds.summary ?? '';
  if (report.toCall === 0) {
    assert.equal(summary, 'Nothing to call, so checking is free.');
    return [];
  }
  const byPot =
    /^Calling costs (\d+)\. An opponent all in for less splits the middle into separate pots, so no single share prices this call\. The call row prices each pot\.$/u.exec(
      summary,
    );
  if (byPot !== null) return [['the call', byPot[1] ?? '', String(potOdds.toCall)]];
  const price =
    /^Calling costs (\d+) to win (?:the (\d+) in the pot|(\d+) of the (\d+) in the middle)\. You break even with an average share of (\d+\.\d)% of the pot after your call\./u.exec(
      summary,
    );
  assert.ok(price !== null, `no price in "${summary}"`);
  const out: (readonly [string, string, string])[] = [
    ['the call', price[1] ?? '', String(potOdds.toCall)],
    ['the pot', price[2] ?? price[3] ?? '', String(potOdds.pot)],
    ['the share a call needs', price[5] ?? '', tile(potOdds.breakEvenEquity)],
  ];
  if (price[4] !== undefined) out.push(['the middle', price[4], String(report.potTotal)]);
  const yours = / Yours is (\d+\.\d)%, (?:(\d+\.\d) points (more|short)|right at break-even)\./u.exec(
    summary,
  );
  if (yours !== null) {
    out.push(['your share', yours[1] ?? '', tile(report.equity.heroEquity)]);
    // The difference of the two figures as printed, so a reader subtracting them gets the same number.
    const gap = Math.abs(
      Number(tile(report.equity.heroEquity)) - Number(tile(potOdds.breakEvenEquity)),
    ).toFixed(1);
    if (yours[2] === undefined) out.push(['the gap', '0.0', gap]);
    else {
      out.push(['the gap', yours[2], gap]);
      out.push(['its direction', yours[3] ?? '', potOdds.equitySurplus > 0 ? 'more' : 'short']);
    }
  }
  const behind = / If they call too, you would call (\d+) to win (\d+), and you need (\d+\.\d)%\.$/u.exec(
    summary,
  );
  if (behind !== null) {
    // The same figures as the working behind the disclosure, which has its own tests.
    const said = /If they call too, you play for (\d+) and need (\d+(?:\.\d)?)%/u.exec(potOdds.explanation);
    assert.ok(said !== null, 'the summary names a seat behind that the working does not');
    out.push(['the call then', behind[1] ?? '', String(potOdds.toCall)]);
    // What a call wins excludes the call itself, as "the pot" does in the sentence before it.
    out.push(['what it wins then', behind[2] ?? '', String(Number(said[1]) - potOdds.toCall)]);
    out.push(['the share then', behind[3] ?? '', Number(said[2]).toFixed(1)]);
  }
  return out;
}

for (const [name, report] of SPOTS) {
  test(`every figure in the price summary is the tile it describes: ${name}`, () => {
    for (const [what, said, field] of figuresOf(report)) assert.equal(said, field, `${what} in ${name}`);
  });
}

test('the summary covers every branch, so a sweep of nothing cannot pass', () => {
  const summaries = SPOTS.map(([, report]) => report.potOdds.summary ?? '');
  assert.ok(
    summaries.some((text) => text.startsWith('Nothing to call')),
    'a free check',
  );
  assert.ok(
    summaries.some((text) => / points short\./u.test(text)),
    'a call short of its price',
  );
  assert.ok(
    summaries.some((text) => / points more\./u.test(text)),
    'a call past its price',
  );
  assert.ok(
    summaries.some((text) => text.includes('If they call too')),
    'a seat behind',
  );
  assert.ok(
    summaries.some((text) => text.includes('no single share prices this call')),
    'an opponent all in for less',
  );
  assert.ok(
    summaries.some((text) => text.includes('right at break-even')),
    'a call exactly at its price',
  );
  assert.ok(
    summaries.some((text) => / of the \d+ in the middle\./u.test(text)),
    'a pot the reader cannot win all of',
  );
  assert.ok(SPOTS.flatMap(([, report]) => figuresOf(report)).length >= 20, 'too few figures were read');
});

test('a summary that misstates a tile is caught (control)', () => {
  const [, report] = SPOTS.find(([, candidate]) => candidate.toCall > 0) ?? [];
  assert.ok(report !== undefined);
  const wrong: CoachReport = {
    ...report,
    potOdds: { ...report.potOdds, breakEvenEquity: report.potOdds.breakEvenEquity + 0.01 },
  };
  assert.ok(
    figuresOf(wrong).some(([, said, field]) => said !== field),
    'a break-even one point off has to disagree with its summary',
  );
});

test('a pot-by-pot call never compares one share against the price', () => {
  assert.doesNotMatch(POT_BY_POT.potOdds.summary ?? '', /Yours is|%/u);
  assert.match(POT_BY_POT.potOdds.explanation, /no single share prices this call/u, 'the working agrees');
});

test('splitAcrossPots is set exactly where the summary prices pot by pot', () => {
  for (const [name, report] of SPOTS) {
    const byPot = (report.potOdds.summary ?? '').includes('no single share prices this call');
    assert.equal(report.potOdds.splitAcrossPots === true, byPot, name);
    if (!byPot) assert.ok(!('splitAcrossPots' in report.potOdds), `${name} carries the key it does not need`);
  }
});

test('nothing else in a pot-by-pot report states one share for the call', () => {
  const said = [
    POT_BY_POT.potOdds.explanation,
    ...POT_BY_POT.teachingNotes,
    summariseCoachReport(POT_BY_POT),
  ];
  for (const text of said)
    assert.doesNotMatch(text, /break(?:s)? even|needs? \d|price (?:is lower|asks for less)/u, text);
  assert.match(summariseCoachReport(SEAT_BEHIND), /, needs \d+\.\d%/u, 'an ordinary spot keeps its price');
});

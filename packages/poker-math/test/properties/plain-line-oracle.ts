/**
 * What each plain line claims, read back from its words and checked against the report's own rows and
 * against figures the caller works out without the Coach. Nothing here imports the templates, so a line
 * whose words are false cannot agree with itself.
 */

import type { CoachReport } from '@prl/contracts';
import { type Ledger, type Row, ungrouped } from './coach-grade-oracle.ts';

export interface PlainFacts {
  readonly report: CoachReport;
  readonly ledger: Ledger;
  /** Always-called value of a bet or raise row, or null where "called" is not one caller. */
  readonly calledValue: (row: Row) => number | null;
  /** The reading less a row, both against the hands that call it. Null where every hand calls. */
  readonly sameHandsGap?: (reading: Row, row: Row) => number | null;
}

export interface PlainReading {
  readonly template: string;
  /** Why the words are false of the report, or null. */
  readonly problem: string | null;
}

const LINE = '(?:[Ff]olding|[Cc]hecking|[Cc]alling|[Bb]etting \\d+|[Rr]aising to \\d+)';
const OPENS = '(?:Fold|Check|Call all in|Call|Bet \\d+(?: to \\d+)?|Raise to (?:between \\d+ and )?\\d+)';
const GAP = '(under 0\\.05|[\\d.]+) units';
const NOISE = 1e-6;

const TEMPLATES: readonly (readonly [string, RegExp])[] = [
  [
    'guide',
    /^Starting guide: (fold|call|raise)\. (?:Your hand is in the top [\d.]+%|About \d+% of starting hands are stronger\.)/u,
  ],
  [
    'weak hand',
    /^Call\. The price is good, but a weak hand often folds to a later bet and wins less than your share suggests\.$/u,
  ],
  [
    'players behind',
    /^Folding is ahead if you count only the pot now\. If the (?:player|(\d) players) yet to match the bet calls? too, calling could pay\.$/u,
  ],
  [
    'depends on callers',
    new RegExp(`^(${OPENS})\\. (${LINE}) could be worth more, but that depends on who calls\\.$`, 'u'),
  ],
  [
    'near tie',
    new RegExp(
      `^Close\\. (${LINE}) and (${LINE}) are worth almost the same (here|if the (?:bet|raise) is called|against the hands that call the (?:bet|raise))\\. The reading leans to (${LINE}) by ${GAP}\\.$`,
      'u',
    ),
  ],
  [
    'sampled',
    new RegExp(
      `^(${OPENS}), but it is not clear-cut\\. Your share is an estimate, and (${LINE}) could be ahead\\.$`,
      'u',
    ),
  ],
  [
    'nothing to compare',
    new RegExp(`^(${OPENS})\\. The table offers no check or call to compare it with\\.$`, 'u'),
  ],
  ['fold, too rarely', /^Fold\. Calling costs (\d+) units? and you win too rarely to pay for it\.$/u],
  [
    'fold, unless others call',
    /^Fold\. Calling costs (\d+) units?\. Counting only the pot now, (?:you win too rarely to pay for it|it wins back less than that on average)\.$/u,
  ],
  ['fold, on average', /^Fold\. Calling costs (\d+) units? and wins back less than that on average\.$/u],
  [
    'call, often enough',
    /^(Call(?: all in)?)\. It costs (\d+) units? and you win often enough to pay for it\.$/u,
  ],
  [
    'call, on average',
    /^(Call(?: all in)?)\. It costs (\d+) units? and wins back more than that on average\.$/u,
  ],
  ['check, nothing else offered', /^Check\. It is free\.$/u],
  ['check, not worth more', /^Check\. It is free, and a (bet|raise) is not worth more here\.$/u],
  [
    'check, only on a guess',
    /^Check\. It is free\. A (bet|raise) does better only on a guess about how often they fold\.$/u,
  ],
  [
    'sized, worth more',
    new RegExp(`^(${OPENS})\\. It is worth more than (${LINE}), even if you are called\\.$`, 'u'),
  ],
  [
    'sized, worth no less',
    new RegExp(`^(${OPENS})\\. It is worth no less than (${LINE}), even if you are called\\.$`, 'u'),
  ],
];

export const PLAIN_TEMPLATES: readonly string[] = TEMPLATES.map(([name]) => name);

const isSized = (row: Row) => row.action === 'bet' || row.action === 'raise';

function rowNamed(rows: readonly Row[], line: string): Row | undefined {
  const words = line.toLowerCase();
  const to = Number(/\d+$/u.exec(words)?.[0] ?? Number.NaN);
  return rows.find((row) => {
    if (row.action === 'bet') return words === `betting ${to}` && row.to === to;
    if (row.action === 'raise') return words === `raising to ${to}` && row.to === to;
    return words === { fold: 'folding', check: 'checking', call: 'calling' }[row.action];
  });
}

/** The order the line opens with is the suggestion's own action, sizes and all-in. */
function opensAs(opens: string, report: CoachReport): boolean {
  const { action, sizeRange } = report.suggestion;
  const row = report.candidates.find((candidate) => candidate.action === action);
  if (action === 'fold') return opens === 'Fold';
  if (action === 'check') return opens === 'Check';
  if (action === 'call') return opens === (row?.allIn === true ? 'Call all in' : 'Call');
  const sizes = [...opens.matchAll(/\d+/gu)].map(([size]) => Number(size));
  return (
    opens.toLowerCase().startsWith(action) &&
    sizes[0] === sizeRange?.min &&
    sizes.at(-1) === sizeRange?.max &&
    (sizes.length === 2) === (sizeRange?.min !== sizeRange?.max)
  );
}

function problemWith(template: string, m: RegExpExecArray, facts: PlainFacts): string | null {
  const { report, ledger, calledValue } = facts;
  const { action, confidence, sizeRange } = report.suggestion;
  const rows: readonly Row[] = report.candidates;
  const reading = rows.find(
    (row) => row.action === action && (!isSized(row) || (row.to ?? 0) >= (sizeRange?.min ?? 0)),
  );
  const best = rows
    .filter((row) => row.action === action && (!isSized(row) || (row.to ?? 0) <= (sizeRange?.max ?? 0)))
    .filter((row) => !isSized(row) || (row.to ?? 0) >= (sizeRange?.min ?? 0))
    .sort((a, b) => b.ev - a.ev)[0];
  const call = rows.find((row) => row.action === 'call');
  const check = rows.find((row) => row.action === 'check');
  if (reading === undefined || best === undefined) return 'the reading has no row';
  const wins = report.equity.perPlayer[0]?.win ?? Number.NaN;
  const needed = call === undefined ? Number.NaN : call.cost / (ledger.winnablePot + call.cost);
  const gapTo = (row: Row) => facts.sameHandsGap?.(best, row) ?? null;
  // The sampled share crosses the price of a call into one pot, so neither word about winning is settled.
  const half = (report.equity.confidenceHalfWidthPoints ?? 0) / 100;
  const share = report.equity.heroEquity;
  const unsettled =
    call?.potShareIfCalled !== undefined && half > 0 && Math.abs(share - needed) < half - NOISE;

  switch (template) {
    case 'guide':
      return report.suggestion.basis === 'starting-guide' && m[1] === action ? null : 'not the guide';
    case 'weak hand':
      if (action !== 'call' || confidence !== 'low' || report.street !== 'preflop') return 'not a weak call';
      if (
        !ledger.opponents.some(
          (seat) => seat.behind > Math.max(0, ledger.heroCommitted + ledger.toCall - seat.committed),
        )
      ) {
        return 'nobody can bet later';
      }
      if (unsettled) return 'the sampling error reaches the price';
      return best.ev >= 0 ? null : 'the price is not good';
    case 'players behind': {
      const level = ledger.heroCommitted + ledger.toCall;
      const owed = ledger.opponents.map((seat) => level - seat.committed).filter((owes) => owes > 0);
      if (action !== 'fold' || call === undefined || call.ev >= 0) return 'folding is not ahead';
      if (owed.length !== Number(m[1] ?? 1)) return `${owed.length} players owe units`;
      const pot = ledger.winnablePot + call.cost + owed.reduce((sum, owes) => sum + owes, 0);
      return report.equity.heroEquity * pot > call.cost ? null : 'calling does not pay even then';
    }
    case 'depends on callers': {
      const row = rowNamed(rows, m[2] ?? '');
      if (!opensAs(m[1] ?? '', report) || row === undefined) return 'names no such row';
      const always = calledValue(row);
      if (always === null) return null;
      const gap = gapTo(row);
      return always > best.ev || (gap !== null && gap < 0) ? null : 'no caller makes it worth more';
    }
    case 'near tie': {
      const [, first = '', second = '', where = '', leans = '', said = ''] = m;
      const row = rowNamed(rows, second);
      if (first.toLowerCase() !== leans || rowNamed(rows, first) !== best || row === undefined) {
        return 'names the wrong rows';
      }
      const value = where === 'here' ? row.ev : where.startsWith('if') ? calledValue(row) : null;
      const gap = where.startsWith('against') ? gapTo(row) : value === null ? null : best.ev - value;
      if (gap === null) return where.startsWith('against') ? 'nobody calls less often' : null;
      if (gap < -NOISE || gap >= ledger.bigBlind / 4) return `the gap is ${gap}`;
      const agrees = said === 'under 0.05' ? gap < 0.05 : Math.abs(Number(said) - gap) < 0.051;
      return agrees ? null : `it says ${said} and the gap is ${gap}`;
    }
    case 'sampled': {
      if (!opensAs(m[1] ?? '', report)) return 'opens with another action';
      if (half <= 0 || confidence === 'reasonable') return 'nothing is sampled, or the chip shows no doubt';
      const row = rowNamed(rows, m[2] ?? '');
      if (row === undefined) return 'names no such row';
      // One pot, and nothing whose value rests on who calls: each line is its share of that pot less its cost.
      if (isSized(row) || isSized(best) || (call !== undefined && call.potShareIfCalled === undefined)) {
        return null;
      }
      const at = (line: Row, of: number) =>
        line.action === 'fold' ? 0 : of * (ledger.winnablePot + line.cost) - line.cost;
      const ends = [-half, half].map((by) => Math.min(1, Math.max(0, share + by)));
      return ends.some((end) => at(row, end) > at(best, end)) ? null : 'it is ahead at neither end';
    }
    case 'nothing to compare':
      if (!opensAs(m[1] ?? '', report)) return 'opens with another action';
      return check === undefined && call === undefined ? null : 'there is a check or a call';
    case 'fold, too rarely':
    case 'fold, unless others call':
    case 'fold, on average': {
      if (action !== 'fold' || call === undefined || call.ev >= 0) return 'a fold is not ahead of a call';
      if (Number(m[1]) !== call.cost) return `a call costs ${call.cost}`;
      const level = ledger.heroCommitted + ledger.toCall;
      const owing = ledger.opponents.filter((seat) => seat.behind > 0 && seat.committed < level);
      if (template === 'fold, unless others call') return owing.length > 0 ? null : 'nobody else can call';
      // One share cannot be set against a pot some of these seats could win only part of.
      const oddPot = ledger.opponents.some(
        (seat) => seat.behind < Math.max(0, level - seat.committed) || seat.behind === 0,
      );
      if (owing.length > 0 && oddPot) return 'another player can still call';
      if (template === 'fold, on average') return null;
      if (unsettled) return 'the sampling error reaches the price';
      if (report.equity.heroEquity > 2 * wins) return 'splits, not wins, make up the share';
      return call.potShareIfCalled !== undefined && wins < needed ? null : 'wins are not what decides it';
    }
    case 'call, often enough':
    case 'call, on average':
      if (!opensAs(m[1] ?? '', report) || best.ev <= 0) return 'a call is not ahead of a fold';
      if (Number(m[2]) !== best.cost) return `a call costs ${best.cost}`;
      if (unsettled) return 'the sampling error reaches the price';
      if (template === 'call, on average') return null;
      return call?.potShareIfCalled !== undefined && wins >= needed ? null : 'wins alone do not pay for it';
    case 'check, nothing else offered':
      return action === 'check' && !rows.some(isSized) ? null : 'a bet or raise was offered';
    case 'check, not worth more': {
      const others = rows.filter(isSized);
      if (action !== 'check' || others.length === 0) return 'there is no such choice';
      return others.every((row) => row.action === m[1] && row.ev <= best.ev) ? null : 'one is worth more';
    }
    case 'check, only on a guess': {
      const ahead = rows.filter((row) => isSized(row) && row.ev > best.ev);
      if (action !== 'check' || ahead.length === 0) return 'none does better';
      const always = ahead.map(calledValue);
      return always.every((value) => value === null || value <= best.ev + NOISE)
        ? null
        : 'one does better called every time';
    }
    case 'sized, worth more':
    case 'sized, worth no less': {
      if (!opensAs(m[1] ?? '', report)) return 'opens with another action or size';
      const bar = rowNamed(rows, m[2] ?? '');
      const others = rows.filter((row) => !isSized(row));
      if (bar === undefined || isSized(bar) || others.some((row) => row.ev > bar.ev)) return 'not the bar';
      const inside = rows.filter(
        (row) =>
          row.action === action &&
          (row.to ?? 0) >= (sizeRange?.min ?? 0) &&
          (row.to ?? 0) <= (sizeRange?.max ?? 0),
      );
      const ahead = inside.flatMap((row) => {
        const value = calledValue(row);
        return value === null ? [] : [value - bar.ev];
      });
      if (ahead.length < inside.length) return null;
      const least = Math.min(...ahead);
      if (template === 'sized, worth more') return least >= 0.05 - NOISE ? null : `ahead by ${least}`;
      return least >= -NOISE && least < 0.05 + NOISE ? null : `ahead by ${least}`;
    }
    default:
      return `no check for ${template}`;
  }
}

/** The template the words belong to, and whether they are true. Two templates for one line is a defect. */
export function readPlain(facts: PlainFacts): PlainReading {
  const plain = ungrouped(facts.report.suggestion.plain);
  const hits = TEMPLATES.flatMap(([name, pattern]) => {
    const m = pattern.exec(plain);
    return m === null ? [] : [{ name, m }];
  });
  const [hit] = hits;
  if (hit === undefined || hits.length > 1) {
    return { template: 'none', problem: `${hits.length} templates match "${plain}"` };
  }
  const problem = problemWith(hit.name, hit.m, facts);
  return { template: hit.name, problem: problem === null ? null : `"${plain}": ${problem}` };
}

/** Words no line may use: a claim to be right, or a warning about money. */
export const NEVER_SAID =
  /\b(?:correct|optimal|gto|solved|guaranteed|always|never|must|should|best|money|chips|right (?:play|answer))\b/iu;

export function longestSentence(text: string): number {
  return Math.max(...text.split(/(?<=[.!?])\s+(?=[A-Z0-9])/u).map((line) => line.split(/\s+/u).length));
}

/**
 * Ceilings only fall. One TSV line per unit, so two branches that shorten different units do not
 * edit the same line. A ceiling may sit a little above the text; further than that is a stale ceiling.
 */

export const AREAS = ['lessons', 'quizzes', 'glossary', 'scenarios', 'profiles', 'pages'];

export function wordSlack(measured) {
  return Math.max(20, Math.ceil(measured * 0.05));
}

export function longSlack(measured) {
  return Math.max(1, Math.ceil(measured * 0.05));
}

export function areaOf(id) {
  if (id.startsWith('lesson/')) return 'lessons';
  if (id.startsWith('quiz/')) return 'quizzes';
  if (id.startsWith('glossary/')) return 'glossary';
  if (id.startsWith('scenario/') || id.startsWith('scenario-bundled/')) return 'scenarios';
  if (
    id.startsWith('profile/') ||
    id.startsWith('trait/') ||
    id.startsWith('setting/') ||
    id.startsWith('disclaimer/')
  ) {
    return 'profiles';
  }
  if (id.startsWith('page/')) return 'pages';
  throw new Error(`no area for ${id}`);
}

export function parseBudgets(text) {
  const entries = [];
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (line.trim() === '' || line.startsWith('#')) continue;
    const parts = line.split('\t');
    if (parts.length !== 3) {
      throw new Error(`budgets.tsv:${index + 1}: expected 3 tab-separated fields`);
    }
    const [id, words, longSentences] = parts;
    if (id === undefined || words === undefined || longSentences === undefined) {
      throw new Error(`budgets.tsv:${index + 1}: expected 3 tab-separated fields`);
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9/_.:[\]-]*$/.test(id)) {
      throw new Error(`budgets.tsv:${index + 1}: bad id ${id}`);
    }
    if (!/^\d+$/.test(words) || !/^\d+$/.test(longSentences)) {
      throw new Error(`budgets.tsv:${index + 1}: ceilings must be integers`);
    }
    entries.push({ id, words: Number(words), longSentences: Number(longSentences) });
  }
  if (entries.length === 0) throw new Error('budgets.tsv has no entries');
  return entries;
}

export function formatBudgets(units) {
  const lines = [
    '# Copy budgets. One unit per line: id, word ceiling, sentences over 25 words.',
    '# Lower both ceilings in the same change that shortens the unit. Do not raise a ceiling.',
    '# Word slack is the larger of 20 and 5% of the measured words.',
    '# Long-sentence slack is the larger of 1 and 5% of the measured count.',
  ];
  const sorted = [...units].sort((left, right) => left.id.localeCompare(right.id));
  for (const unit of sorted) lines.push(`${unit.id}\t${unit.words}\t${unit.longSentences}`);
  lines.push('');
  return lines.join('\n');
}

function pushGap(problems, id, kind, ceiling, measured, slack) {
  const gap = ceiling - measured;
  if (gap > slack) {
    problems.push(
      `${id}: ${kind} ceiling ${ceiling} is ${gap} above ${measured}, past the slack of ${slack}`,
    );
  }
}

/** Problems a ceiling file has against a measurement. Empty means the file may stand. */
export function budgetProblems(units, entries) {
  const problems = [];
  if (units.length === 0) problems.push('measured no units');
  const byId = new Map();
  for (const entry of entries) {
    if (byId.has(entry.id)) problems.push(`${entry.id}: duplicate budget entry`);
    byId.set(entry.id, entry);
  }
  const seen = new Set();
  for (const unit of units) {
    seen.add(unit.id);
    areaOf(unit.id);
    const entry = byId.get(unit.id);
    if (entry === undefined) {
      problems.push(`${unit.id}: no budget entry`);
      continue;
    }
    if (unit.words === 0) {
      problems.push(`${unit.id}: measured no reader-visible words`);
      continue;
    }
    if (unit.words > entry.words) {
      problems.push(`${unit.id}: ${unit.words} words exceeds ceiling ${entry.words}`);
    } else {
      pushGap(problems, unit.id, 'word', entry.words, unit.words, wordSlack(unit.words));
    }
    if (unit.longSentences > entry.longSentences) {
      const count = unit.longSentences;
      problems.push(`${unit.id}: ${count} sentences over 25 words exceeds ceiling ${entry.longSentences}`);
    } else {
      pushGap(
        problems,
        unit.id,
        'long-sentence',
        entry.longSentences,
        unit.longSentences,
        longSlack(unit.longSentences),
      );
    }
  }
  for (const entry of entries) {
    if (!seen.has(entry.id)) problems.push(`${entry.id}: budget entry names a unit that does not exist`);
  }
  return problems;
}

export function totalsByArea(units) {
  const areas = new Map();
  for (const area of AREAS) areas.set(area, { units: 0, words: 0, longSentences: 0 });
  const overall = { units: 0, words: 0, longSentences: 0 };
  for (const unit of units) {
    const area = areas.get(areaOf(unit.id));
    if (area === undefined) throw new Error(`no total for ${unit.id}`);
    area.units += 1;
    area.words += unit.words;
    area.longSentences += unit.longSentences;
    overall.units += 1;
    overall.words += unit.words;
    overall.longSentences += unit.longSentences;
  }
  return { areas, overall };
}

export function formatTotals(units) {
  const { areas, overall } = totalsByArea(units);
  const lines = ['copy budget totals'];
  for (const name of AREAS) {
    const row = areas.get(name);
    if (row === undefined) continue;
    lines.push(`  ${name}: ${row.words} words, ${row.longSentences} long sentences (${row.units} units)`);
  }
  const tail = `${overall.words} words, ${overall.longSentences} long sentences (${overall.units} units)`;
  lines.push(`  overall: ${tail}`);
  return lines.join('\n');
}

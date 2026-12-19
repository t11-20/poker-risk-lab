/**
 * One measured unit per lesson, quiz, glossary entry, scenario, profile surface and page file.
 * Page text is read from source, not from a render, so the count does not move when a request fails.
 * Legal pages are omitted. Generated Coach views and commentary templates are not page copy.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LAB_SCENARIOS } from '../../apps/web/src/fixtures/scenarios.ts';
import {
  ATTRIBUTION_DISCLAIMER,
  COURSE_PROFILE_DISCLAIMER,
  UNIVERSAL_DISCLAIMER,
} from '../../packages/poker-ai/src/labelling.ts';
import { DIFFICULTY_SETTINGS, PROFILES } from '../../packages/poker-ai/src/profiles.ts';
import { TRAIT_DESCRIPTIONS, TRAIT_KEYS, TRAIT_LABELS } from '../../packages/poker-ai/src/traits.ts';
import { extractReaderChunks } from './extract.mjs';
import { joinReaderChunks, measureText } from './measure.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** File names a page walk must not measure, even if a later root starts including their directory. */
export const EXCLUDED_FILE_NAMES = new Set(['legal-config.ts', 'commentary.ts', 'coach-views.json']);

const PAGE_ROOTS = ['apps/web/src/app', 'apps/web/src/components', 'apps/web/src/lib', 'packages/ui/src'];

const SKIP_DIRS = new Set([
  'terms',
  'privacy',
  'responsible-use',
  'fixtures',
  'styles',
  'node_modules',
  'dist',
]);

function readJsonArray(path) {
  const parsed = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(parsed) || parsed.length === 0) throw new Error(`${path} has no records`);
  return parsed;
}

function readJsonDir(dir) {
  const names = readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort();
  if (names.length === 0) throw new Error(`no json under ${dir}`);
  const records = [];
  for (const name of names) {
    for (const record of readJsonArray(join(dir, name))) records.push(record);
  }
  return records;
}

function blockChunks(block) {
  switch (block.kind) {
    case 'prose':
    case 'heading':
      return [block.text];
    case 'list':
      return block.items;
    case 'callout':
      return [block.title, block.text];
    case 'formula':
      return [block.expression, block.explanation];
    case 'liveCalculation':
      return block.title === undefined ? [block.caption] : [block.caption, block.title];
    case 'scenarioLink':
      return [block.prompt];
    default:
      throw new Error(`unknown lesson block ${block.kind}`);
  }
}

function lessonChunks(lesson) {
  const chunks = [lesson.title, lesson.summary, ...lesson.keyTakeaways];
  for (const block of lesson.blocks) {
    for (const chunk of blockChunks(block)) chunks.push(chunk);
  }
  return chunks;
}

function quizChunks(quiz) {
  const chunks = [quiz.title, quiz.reviewAdvice];
  for (const question of quiz.questions) {
    chunks.push(question.prompt, question.explanation);
    for (const option of question.options ?? []) chunks.push(option);
    for (const note of question.optionNotes ?? []) chunks.push(note);
  }
  return chunks;
}

function scenarioChunks(scenario) {
  // `expectedInsight` is a machine claim, not a sentence the learner reads.
  const chunks = [scenario.title, scenario.question, scenario.facingAction, scenario.reasoning];
  for (const assumption of scenario.assumptions) chunks.push(assumption);
  for (const mistake of scenario.commonMistakes) chunks.push(mistake);
  for (const seat of scenario.seats) chunks.push(seat.label);
  if (typeof scenario.opponentRange?.label === 'string') chunks.push(scenario.opponentRange.label);
  return chunks;
}

function unit(id, chunks) {
  const text = joinReaderChunks(chunks);
  return { id, text, ...measureText(text) };
}

function pageFiles(root) {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(path);
        continue;
      }
      if (!entry.isFile() || EXCLUDED_FILE_NAMES.has(entry.name)) continue;
      if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name) || entry.name.endsWith('.d.ts')) {
        continue;
      }
      files.push(path);
    }
  };
  walk(join(REPO_ROOT, root));
  return files;
}

function pageUnits() {
  const units = [];
  for (const root of PAGE_ROOTS) {
    for (const file of pageFiles(root)) {
      const chunks = extractReaderChunks(readFileSync(file, 'utf8'));
      const measured = unit(`page/${relative(REPO_ROOT, file).split(sep).join('/')}`, chunks);
      // A file of identifiers is not a unit. The first sentence added there has no ceiling and fails.
      if (measured.words > 0) units.push(measured);
    }
  }
  return units;
}

/** Every reader-visible unit. Throws when a content directory is empty, so a rename cannot pass. */
export function collectUnits() {
  const data = join(REPO_ROOT, 'packages/content/data');
  const lessons = readJsonDir(join(data, 'lessons'));
  const quizzes = readJsonArray(join(data, 'quizzes.json'));
  const glossary = readJsonArray(join(data, 'glossary.json'));
  const scenarios = readJsonDir(join(data, 'scenarios'));
  if (lessons.length < 17) throw new Error(`read ${lessons.length} lessons`);
  if (quizzes.length < 17) throw new Error(`read ${quizzes.length} quizzes`);
  if (glossary.length < 50) throw new Error(`read ${glossary.length} glossary entries`);
  if (scenarios.length < 30) throw new Error(`read ${scenarios.length} scenarios`);
  if (PROFILES.length < 12) throw new Error(`read ${PROFILES.length} profiles`);
  if (LAB_SCENARIOS.length < 6) throw new Error(`read ${LAB_SCENARIOS.length} bundled scenarios`);

  const units = [];
  for (const lesson of lessons) units.push(unit(`lesson/${lesson.id}`, lessonChunks(lesson)));
  for (const quiz of quizzes) units.push(unit(`quiz/${quiz.id}`, quizChunks(quiz)));
  for (const entry of glossary) {
    const chunks = [entry.term, entry.definition];
    if (typeof entry.formula === 'string') chunks.push(entry.formula);
    units.push(unit(`glossary/${entry.id}`, chunks));
  }
  for (const scenario of scenarios) units.push(unit(`scenario/${scenario.id}`, scenarioChunks(scenario)));
  for (const scenario of LAB_SCENARIOS) {
    units.push(unit(`scenario-bundled/${scenario.id}`, scenarioChunks(scenario)));
  }
  for (const profile of PROFILES) {
    const chunks = [
      profile.naming.archetypeName,
      profile.naming.archetypeTagline,
      profile.modelBasis,
      ...profile.learnFrom,
      ...profile.styleNotes,
      ...profile.counterStrategy,
    ];
    if (profile.naming.attributedName !== undefined) chunks.push(profile.naming.attributedName);
    units.push(unit(`profile/${profile.naming.id}`, chunks));
  }
  for (const key of TRAIT_KEYS) {
    units.push(unit(`trait/${key}`, [TRAIT_LABELS[key], TRAIT_DESCRIPTIONS[key]]));
  }
  for (const [id, setting] of Object.entries(DIFFICULTY_SETTINGS)) {
    units.push(unit(`setting/${id}`, [setting.label, setting.description]));
  }
  units.push(
    unit('disclaimer/universal', [UNIVERSAL_DISCLAIMER]),
    unit('disclaimer/attribution', [ATTRIBUTION_DISCLAIMER]),
    unit('disclaimer/course', [COURSE_PROFILE_DISCLAIMER]),
  );
  for (const page of pageUnits()) units.push(page);
  if (units.length === 0) throw new Error('measured no units');
  return units;
}

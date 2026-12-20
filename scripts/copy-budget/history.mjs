/**
 * The ceilings at the merge base with origin/main. Each way the comparison can be impossible comes
 * back as a reason, so a caller skips loudly instead of comparing the file with itself.
 */

import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseBudgets } from './budget.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FILE = 'scripts/copy-budget/budgets.tsv';

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function firstLine(error) {
  const stderr = error?.stderr?.toString().trim();
  if (stderr) return stderr.split('\n')[0];
  return error instanceof Error ? error.message.split('\n')[0] : String(error);
}

/** `{ base, entries }`, or `{ skip }` naming why there is nothing to compare against. */
export function mergeBaseBudgets(cwd = REPO, ref = 'origin/main') {
  let base;
  let head;
  try {
    base = git(['merge-base', 'HEAD', ref], cwd);
    head = git(['rev-parse', 'HEAD'], cwd);
  } catch (error) {
    return { skip: `git merge-base HEAD ${ref} failed (${firstLine(error)})` };
  }
  if (base === '') return { skip: `git merge-base HEAD ${ref} returned nothing` };
  if (base === head) {
    return { skip: `HEAD ${head.slice(0, 12)} is the merge base with ${ref}, so there is no earlier file` };
  }
  let text;
  try {
    text = git(['show', `${base}:${FILE}`], cwd);
  } catch (error) {
    return { skip: `merge base ${base.slice(0, 12)} has no ${FILE} (${firstLine(error)})` };
  }
  try {
    return { base, entries: parseBudgets(text) };
  } catch (error) {
    return { skip: `${FILE} at merge base ${base.slice(0, 12)} does not parse (${firstLine(error)})` };
  }
}

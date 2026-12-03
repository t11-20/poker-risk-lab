#!/usr/bin/env node
/**
 * The counsel pack and the legal register cite code by file and line. This fails when a cited file is
 * missing or a cited line is past its end. It cannot tell whether a line still says what the text claims.
 *
 * Grammar: `path:12-14,20` cites a path from the repository root or the document's own directory. A bare
 * `:30` continues the last path cited in the same section. A mention such as `apps/api/src` must exist
 * when its first segment is a top-level entry of the repository.
 *
 * Run with:  node --test scripts/doc-citations.test.mjs
 */

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const DOCS = ['docs/production/counsel-pack.md', 'docs/production/legal-register.md'];

const CITATION = /`([^`\s:]*):(\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*)`/gu;
const MENTION = /`([\w.@-]+(?:\/[\w.@-]+)+\/?)`/gu;
const HEADING = /^>?\s*#+\s/u;

/**
 * Every problem with one document's citations, and how many it read. `fs` is injected so the controls
 * run against an in-memory tree.
 */
function checkCitations(text, docDir, fs) {
  const problems = [];
  let cited = 0;
  let anchor = null;
  const lines = text.split('\n');
  for (const [index, line] of lines.entries()) {
    const where = `line ${index + 1}`;
    if (HEADING.test(line)) anchor = null;
    for (const match of line.matchAll(MENTION)) {
      const path = match[1];
      if (fs.topLevel(path.split('/')[0]) && !fs.exists(path)) {
        problems.push(`${where}: ${path} does not exist`);
      }
    }
    for (const match of line.matchAll(CITATION)) {
      const [token, written, ranges] = match;
      cited += 1;
      let path = anchor;
      if (written !== '') {
        path = [written, join(docDir, written)].find((candidate) => fs.isFile(candidate)) ?? null;
        if (path === null) {
          problems.push(`${where}: ${token} names a file that does not exist`);
          anchor = null;
          continue;
        }
        anchor = path;
      } else if (path === null) {
        problems.push(`${where}: ${token} continues no earlier citation in its section`);
        continue;
      }
      const length = fs.lineCount(path);
      for (const range of ranges.split(',')) {
        const [start, end = start] = range.split('-').map(Number);
        if (start < 1 || end < start) {
          problems.push(`${where}: ${token} has the range ${range} backwards`);
        } else if (end > length) {
          problems.push(`${where}: ${token} cites line ${end} of ${path}, which has ${length}`);
        }
      }
    }
  }
  return { cited, problems };
}

const TOP_LEVEL = new Set(readdirSync(REPO));

const diskFs = {
  topLevel: (segment) => TOP_LEVEL.has(segment),
  exists: (path) => existsSync(join(REPO, path)),
  isFile: (path) => existsSync(join(REPO, path)) && statSync(join(REPO, path)).isFile(),
  lineCount: (path) => readFileSync(join(REPO, path), 'utf8').replace(/\n$/u, '').split('\n').length,
};

function memoryFs(files) {
  return {
    topLevel: (segment) => Object.keys(files).some((path) => path.split('/')[0] === segment),
    exists: (path) => Object.keys(files).some((name) => name === path || name.startsWith(`${path}/`)),
    isFile: (path) => path in files,
    lineCount: (path) => files[path],
  };
}

describe('the legal documents cite lines that exist', () => {
  for (const doc of DOCS) {
    it(`${doc} cites only files that exist, within their length`, () => {
      const { cited, problems } = checkCitations(readFileSync(join(REPO, doc), 'utf8'), dirname(doc), diskFs);
      assert.ok(cited > 100, `read only ${cited} citations in ${doc}`);
      assert.deepEqual(problems, []);
    });
  }
});

describe('NEGATIVE CONTROL — each failure is caught', () => {
  const fs = memoryFs({ 'apps/a.ts': 10, 'docs/production/sibling.md': 5 });

  it('passes a citation that is in range, a continuation and a document-relative path', () => {
    const text = 'see `apps/a.ts:1-10` and `:4`\n\n`sibling.md:5` and `apps/a.ts`';
    assert.deepEqual(checkCitations(text, 'docs/production', fs), { cited: 3, problems: [] });
  });

  it('fails a line past the end of the file', () => {
    const { problems } = checkCitations('`apps/a.ts:9-11`', 'docs/production', fs);
    assert.match(problems.join('\n'), /cites line 11 of apps\/a\.ts, which has 10/u);
  });

  it('fails a cited file or a mentioned path that does not exist', () => {
    const { problems } = checkCitations('`apps/gone.ts:1` and `apps/gone`', 'docs/production', fs);
    assert.equal(problems.length, 2);
  });

  it('fails a continuation with nothing before it in its section', () => {
    const { problems } = checkCitations('`apps/a.ts:1`\n## Next\n`:2`', 'docs/production', fs);
    assert.match(problems.join('\n'), /continues no earlier citation/u);
  });

  it('checks a continuation against the file it continues', () => {
    const { problems } = checkCitations('`apps/a.ts:1` then `:11`', 'docs/production', fs);
    assert.match(problems.join('\n'), /cites line 11/u);
  });
});

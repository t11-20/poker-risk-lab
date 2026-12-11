#!/usr/bin/env node
/**
 * Tests for the client bundle audit, on builds made in memory in the shapes Next 16's Turbopack writes.
 * Each control puts one leak back and asserts the audit names it.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { gzipSync } from 'node:zlib';
import {
  ALLOWED_ROUTES,
  audit,
  CRYPTO_POLYFILL_MARKERS,
  collectWorkers,
  DEFAULT_FIRST_LOAD_GZIP_KIB,
  FIRST_LOAD_GZIP_KIB,
  NO_ODDS_ROUTES,
  POKER_MATH_MARKERS,
  POKER_MATH_WITNESS,
  parseClientManifest,
  REPO_ROOT,
  readBuild,
  workerChunkLists,
} from './client-bundle-audit.mjs';

const POLYFILL = `!function(){${CRYPTO_POLYFILL_MARKERS.map((m) => JSON.stringify(m)).join(';')}}();`;
const POKER_MATH = `!function(){${POKER_MATH_MARKERS.map((m) => JSON.stringify(m)).join(';')}}();`;
const ROOT = ['static/chunks/runtime.js'];
const LAYOUT = 'static/chunks/layout.js';
const ROUTES = [
  '/',
  '/_global-error',
  '/_not-found',
  '/age-check',
  '/checks',
  '/lab',
  '/lab/[scenarioId]',
  '/lab/spots',
  '/lab/spots/edit',
  '/learn',
  '/learn/[lessonId]',
  '/learn/glossary',
  '/legends',
  '/legends/[profileId]',
  '/legends/compare',
  '/legends/hand-review',
  '/legends/hand-review/demo',
  '/play',
  '/privacy',
  '/record',
  '/responsible-use',
  '/review',
  '/review/[handId]',
  '/terms',
];

/**
 * A clean build: the polyfill sits in a chunk only /review/[handId] loads, poker-math in one only /play
 * loads, and one worker exists.
 */
function cleanBuild() {
  const chunks = new Map([
    [
      'static/chunks/runtime.js',
      'e.v(e.r(1).f("static/chunks/turbopack-worker-a.js",["static/chunks/w.js"]))',
    ],
    [LAYOUT, 'layout'],
    ['static/chunks/w.js', 'worker code'],
    ['static/chunks/turbopack-worker-a.js', 'worker entry'],
    ['static/chunks/proof.js', POLYFILL],
    ['static/chunks/coach.js', POKER_MATH],
  ]);
  const routes = new Map(ROUTES.map((route) => [route, [...ROOT, LAYOUT]]));
  routes.get('/review/[handId]').push('static/chunks/proof.js');
  routes.get(POKER_MATH_WITNESS.route).push('static/chunks/coach.js');
  return { expectedRoutes: [...ROUTES], routes, chunks, workers: collectWorkers(chunks) };
}

const gzipSize = (text) => gzipSync(text, { level: 6 }).length;
const routeGzipSize = ({ routes, chunks }, route) =>
  routes.get(route).reduce((sum, file) => sum + gzipSize(chunks.get(file)), 0);
const payload = (key, bytes) => createHash('shake256', { outputLength: bytes }).update(key).digest('base64');

// Leave room for a tiny separate chunk whose fixed gzip overhead lets the fixture hit the exact byte.
function chunkBelowBoundary(route, budget) {
  const data = payload(route, budget);
  let low = 1;
  let high = data.length;
  while (low <= high) {
    const length = Math.floor((low + high) / 2);
    const text = data.slice(0, length);
    const remaining = budget - gzipSize(text);
    if (remaining < 28) high = length - 1;
    else if (remaining > 60) low = length + 1;
    else return { text, remaining };
  }
  assert.fail(`could not size the boundary fixture for ${route}`);
}

describe('client bundle audit', () => {
  it('passes a build whose polyfill reaches only the allowed route', () => {
    const { problems, sizes } = audit(cleanBuild());
    assert.deepEqual(problems, []);
    assert.deepEqual(
      sizes.filter((row) => row.polyfill).map((row) => row.route),
      [...ALLOWED_ROUTES.keys()],
    );
  });

  it('NEGATIVE CONTROL — sums chunks that individually fit but together exceed a ceiling', () => {
    const build = cleanBuild();
    const ceiling = 249 * 1024;
    const files = build.routes.get('/play');
    for (const name of ['table', 'seats', 'controls']) {
      const file = `static/chunks/${name}.js`;
      build.chunks.set(file, payload(name, 90 * 1024));
      files.push(file);
    }
    assert.ok(files.every((file) => gzipSize(build.chunks.get(file)) < ceiling));
    const size = routeGzipSize(build, '/play');
    assert.ok(size > ceiling);
    assert.deepEqual(audit(build).problems, [
      `/play first-load JS gzip is ${size} bytes, ceiling ${ceiling} bytes (${size - ceiling} bytes over)`,
    ]);
  });

  it('NEGATIVE CONTROL — names every route pushed over by growth in the shared layout', () => {
    const build = cleanBuild();
    const ceilingOf = (route) => (FIRST_LOAD_GZIP_KIB.get(route) ?? DEFAULT_FIRST_LOAD_GZIP_KIB) * 1024;
    // Aim the shared total midway between the two lowest ceilings the plain routes carry, sized by this zlib.
    const plain = ROUTES.filter((route) => routeGzipSize(build, route) === routeGzipSize(build, '/terms'));
    const levels = [...new Set(plain.map(ceilingOf))].sort((a, b) => a - b);
    const [lower, upper] = levels.filter((ceiling) => ceiling >= ceilingOf('/terms'));
    assert.ok(lower !== undefined && upper !== undefined, `need two ceiling levels, got ${levels}`);
    const target = Math.floor((lower + upper) / 2);
    const base = routeGzipSize(build, '/terms') - gzipSize(build.chunks.get(LAYOUT));
    const data = payload('layout', target);
    let low = 1;
    let high = data.length;
    let layout = '';
    while (low <= high) {
      const length = Math.floor((low + high) / 2);
      layout = `/* ${data.slice(0, length)} */`;
      const total = base + gzipSize(layout);
      if (total < target - 256) low = length + 1;
      else if (total > target + 256) high = length - 1;
      else break;
    }
    build.chunks.set(LAYOUT, layout);
    const size = routeGzipSize(build, '/terms');
    assert.ok(size > lower && size < upper, `shared total ${size} is not between ${lower} and ${upper}`);

    const over = ROUTES.filter((route) => routeGzipSize(build, route) > ceilingOf(route));
    assert.ok(over.includes('/terms') && !over.includes('/play'), `unexpected routes over: ${over}`);
    assert.ok(over.length >= 2, 'shared growth must push more than one route over');
    const expected = over
      .toSorted((a, b) => a.localeCompare(b))
      .map((route) => {
        const total = routeGzipSize(build, route);
        const ceiling = ceilingOf(route);
        return `${route} first-load JS gzip is ${total} bytes, ceiling ${ceiling} bytes (${total - ceiling} bytes over)`;
      });
    assert.deepEqual(audit(build).problems, expected);
  });

  it('measures at gzip level 6, the level the ceiling table was measured at', () => {
    const build = cleanBuild();
    const file = 'static/chunks/source.js';
    const text = readFileSync(join(REPO_ROOT, 'scripts', 'client-bundle-audit.mjs'), 'utf8').repeat(20);
    assert.notEqual(gzipSync(text, { level: 6 }).length, gzipSync(text, { level: 9 }).length);
    build.chunks.set(file, text);
    build.routes.get('/play').push(file);
    const row = audit(build).sizes.find(({ route }) => route === '/play');
    assert.equal(row?.gzip, routeGzipSize(build, '/play'));
  });

  it('NEGATIVE CONTROL — allows compressible first-load JS whose raw size exceeds the gzip ceiling', () => {
    const build = cleanBuild();
    const file = 'static/chunks/compressible.js';
    const text = 'x'.repeat(300 * 1024);
    build.chunks.set(file, text);
    build.routes.get('/play').push(file);
    assert.ok(Buffer.byteLength(text) > 249 * 1024 && routeGzipSize(build, '/play') < 249 * 1024);
    assert.deepEqual(audit(build).problems, []);
  });

  for (const [route, kib] of [
    ['/play', 249],
    ['/new-lesson', 160],
  ]) {
    it(`NEGATIVE CONTROL — ${route} passes at its gzip ceiling and fails one byte over`, () => {
      const build = cleanBuild();
      if (!build.routes.has(route)) {
        build.expectedRoutes.push(route);
        build.routes.set(route, [...ROOT, LAYOUT]);
      }
      const ceiling = kib * 1024;
      const { text, remaining } = chunkBelowBoundary(route, ceiling - routeGzipSize(build, route));
      const body = 'static/chunks/boundary.js';
      const pad = 'static/chunks/pad.js';
      const padLength = remaining - gzipSize('') + 1;
      const padding = Array.from({ length: padLength }, (_, i) => String.fromCharCode(33 + i)).join('');
      build.routes.get(route).push(body, pad);
      build.chunks.set(body, text);
      build.chunks.set(pad, padding.slice(0, -1));
      assert.equal(routeGzipSize(build, route), ceiling);
      const atCeiling = audit(build);
      assert.equal(atCeiling.sizes.find((row) => row.route === route).ceiling, ceiling);
      assert.deepEqual(atCeiling.problems, []);

      build.chunks.set(pad, padding);
      assert.equal(routeGzipSize(build, route), ceiling + 1);
      assert.deepEqual(audit(build).problems, [
        `${route} first-load JS gzip is ${ceiling + 1} bytes, ceiling ${ceiling} bytes (1 bytes over)`,
      ]);
    });
  }

  it('NEGATIVE CONTROL — rejects a ceiling for a route absent from the build', () => {
    const build = cleanBuild();
    build.routes.delete('/legends/compare');
    build.expectedRoutes = build.expectedRoutes.filter((route) => route !== '/legends/compare');
    assert.deepEqual(audit(build).problems, [
      '/legends/compare has a first-load JS ceiling but is not in the route manifest',
    ]);
  });

  it('NEGATIVE CONTROL — names every route that ships the polyfill through a shared chunk', () => {
    const build = cleanBuild();
    build.chunks.set('static/chunks/layout.js', POLYFILL);
    const { problems } = audit(build);
    for (const route of ROUTES.filter((r) => !ALLOWED_ROUTES.has(r))) {
      assert.ok(
        problems.some((p) => p.startsWith(`${route} ships the crypto polyfill`)),
        `${route} not named in:\n${problems.join('\n')}`,
      );
    }
  });

  it('NEGATIVE CONTROL — catches one marker on its own, not only the full set', () => {
    for (const marker of CRYPTO_POLYFILL_MARKERS) {
      const build = cleanBuild();
      build.chunks.set('static/chunks/layout.js', `x(${JSON.stringify(marker)})`);
      assert.ok(
        audit(build).problems.some((p) => p.startsWith('/privacy ships')),
        marker,
      );
    }
  });

  it('NEGATIVE CONTROL — catches a worker that loads the polyfill', () => {
    const build = cleanBuild();
    build.chunks.set('static/chunks/w.js', POLYFILL);
    const { problems } = audit(build);
    assert.ok(
      problems.some((p) => p.startsWith('worker static/chunks/turbopack-worker-a.js from')),
      problems,
    );
  });

  it('NEGATIVE CONTROL — checks every chunk list of a worker entry that two chunks spawn', () => {
    const build = cleanBuild();
    const spawn = (files) => `e.v(e.r(1).f("static/chunks/turbopack-worker-a.js",${JSON.stringify(files)}))`;
    // Ahead of the clean spawner, and listing the allowed route's own polyfill chunk, so only the
    // worker check can see it.
    build.chunks = new Map([
      ['static/chunks/first.js', spawn(['static/chunks/proof.js'])],
      ...build.chunks,
      ['static/chunks/second.js', spawn(['static/chunks/w.js'])],
    ]);
    build.workers = collectWorkers(build.chunks);
    assert.deepEqual(audit(build).problems, [
      'worker static/chunks/turbopack-worker-a.js from static/chunks/first.js ships the crypto polyfill in ' +
        'static/chunks/proof.js',
    ]);
    assert.equal(build.workers.length, 3);
  });

  it('NEGATIVE CONTROL — counts a spawn site whose chunk list is not written inline', () => {
    const build = cleanBuild();
    // The list sits in a variable, so the inline pattern cannot read it, while another site parses.
    build.chunks.set(
      'static/chunks/third.js',
      'var t=["static/chunks/proof.js"];e.v(e.r(1).f("static/chunks/turbopack-worker-a.js",t))',
    );
    build.workers = collectWorkers(build.chunks);
    assert.ok(
      audit(build).problems.includes(
        'static/chunks/third.js spawns 1 worker(s) but this gate read 0 chunk list(s) there',
      ),
      'a spawn site the parser cannot read passed unchecked',
    );
  });

  it('NEGATIVE CONTROL — names a listed chunk that was never read, such as one in a nested directory', () => {
    const build = cleanBuild();
    build.routes.get('/lab').push('static/chunks/nested/lazy.js');
    build.workers[0].files.push('static/chunks/nested/w.js');
    const { problems } = audit(build);
    assert.ok(
      problems.includes('/lab lists static/chunks/nested/lazy.js, which was never read, so it is unchecked'),
    );
    assert.ok(
      problems.some(
        (p) =>
          p.startsWith('worker static/chunks/turbopack-worker-a.js from static/chunks/runtime.js') &&
          p.includes('lists static/chunks/nested/w.js, which was never read'),
      ),
      problems,
    );
  });

  it('NEGATIVE CONTROL — refuses a build missing one page its route manifest names', () => {
    const build = cleanBuild();
    build.routes.delete('/terms');
    assert.deepEqual(audit(build).problems, [
      '/terms is a page in the route manifest whose chunks were not read',
      `/terms does no odds maths (${NO_ODDS_ROUTES.get('/terms')}) but the build has no such route`,
    ]);
    const extra = cleanBuild();
    extra.routes.set('/unexpected', extra.routes.get('/terms'));
    assert.deepEqual(audit(extra).problems, ['/unexpected was read but is not in the route manifest']);
  });

  it('NEGATIVE CONTROL — catches a lazily loaded chunk that no route lists', () => {
    const build = cleanBuild();
    build.chunks.set('static/chunks/lazy.js', POLYFILL);
    const { problems } = audit(build);
    assert.ok(
      problems.some((p) => p.startsWith('static/chunks/lazy.js carries the crypto polyfill')),
      problems,
    );
  });

  it('NEGATIVE CONTROL — names every no-odds route when the shared layout ships poker-math', () => {
    const build = cleanBuild();
    build.chunks.set('static/chunks/layout.js', POKER_MATH);
    const { problems } = audit(build);
    for (const route of NO_ODDS_ROUTES.keys()) {
      assert.ok(
        problems.includes(
          `${route} does no odds maths (${NO_ODDS_ROUTES.get(route)}) yet ships poker-math in static/chunks/layout.js`,
        ),
        `${route} not named in:\n${problems.join('\n')}`,
      );
    }
    assert.equal(problems.length, NO_ODDS_ROUTES.size);
  });

  it('NEGATIVE CONTROL — catches one poker-math marker on its own, not only the full set', () => {
    for (const marker of POKER_MATH_MARKERS) {
      const build = cleanBuild();
      build.chunks.set('static/chunks/layout.js', `x(${JSON.stringify(marker)})`);
      assert.ok(
        audit(build).problems.some((p) => p.startsWith('/terms does no odds maths')),
        marker,
      );
    }
  });

  it('NEGATIVE CONTROL — reads every first-load file of a route, not only its last', () => {
    const build = cleanBuild();
    build.chunks.set(ROOT[0], POKER_MATH);
    assert.ok(
      audit(build).problems.some((p) => p.startsWith('/terms does no odds maths') && p.includes(ROOT[0])),
      audit(build).problems.join('\n'),
    );
  });

  it('refuses a no-odds route whose first-load JS is empty, rather than passing over nothing', () => {
    for (const files of [[], ['static/chunks/empty.js']]) {
      const build = cleanBuild();
      build.chunks.set('static/chunks/empty.js', '');
      build.routes.set('/terms', files);
      assert.deepEqual(audit(build).problems, [
        `/terms does no odds maths (${NO_ODDS_ROUTES.get('/terms')}) but its first-load JS read as empty, so it is unchecked`,
      ]);
    }
  });

  it('refuses when the witness route stops carrying a poker-math marker, rather than passing over nothing', () => {
    for (const marker of POKER_MATH_MARKERS) {
      const build = cleanBuild();
      build.chunks.set(
        'static/chunks/coach.js',
        POKER_MATH_MARKERS.filter((m) => m !== marker)
          .map((m) => JSON.stringify(m))
          .join(';'),
      );
      const { problems } = audit(build);
      assert.equal(problems.length, 1, problems.join('\n'));
      assert.ok(problems[0].includes(`lacks ${JSON.stringify(marker)}: the markers are stale`), problems[0]);
    }
    const gone = cleanBuild();
    gone.routes.delete(POKER_MATH_WITNESS.route);
    gone.expectedRoutes = gone.expectedRoutes.filter((route) => route !== POKER_MATH_WITNESS.route);
    assert.deepEqual(audit(gone).problems, [
      `${POKER_MATH_WITNESS.route} must carry poker-math but the build has no such route`,
      `${POKER_MATH_WITNESS.route} has a first-load JS ceiling but is not in the route manifest`,
    ]);
  });

  it('refuses a worker whose chunk list it could not read', () => {
    const build = cleanBuild();
    build.workers = [];
    assert.ok(
      audit(build).problems.some((p) => p.includes('is a worker whose chunk list this gate could not')),
    );
  });

  it('refuses when the allowed route stops matching the markers, rather than passing over nothing', () => {
    const build = cleanBuild();
    build.chunks.set('static/chunks/proof.js', JSON.stringify(CRYPTO_POLYFILL_MARKERS[0]));
    assert.ok(audit(build).problems.some((p) => p.includes('the markers are stale')));
  });

  it('refuses a sweep of nothing [empty subject: verdict]', () => {
    const { problems } = audit({ expectedRoutes: [], routes: new Map(), chunks: new Map(), workers: [] });
    assert.ok(problems.includes('the route manifest lists no pages'));
    assert.ok(problems.some((p) => p.startsWith('read no JS chunks')));
    assert.ok(problems.some((p) => p.includes('but the build has no such route')));
    assert.ok(problems.some((p) => p.startsWith(`${POKER_MATH_WITNESS.route} must carry poker-math`)));
    for (const route of NO_ODDS_ROUTES.keys()) {
      assert.ok(
        problems.some((p) => p.startsWith(`${route} does no odds maths`)),
        route,
      );
    }
  });
});

describe('the build readers', () => {
  const manifest = (key, entries) =>
    'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\n' +
    `globalThis.__RSC_MANIFEST[${JSON.stringify(key)}] = ${JSON.stringify({ clientModules: {}, entryJSFiles: entries })};\n`;

  it('reads a page manifest: layouts and the page load first, the error boundary does not', () => {
    const parsed = parseClientManifest(
      manifest('/lab/page', {
        '[project]/apps/web/src/app/layout': ['static/chunks/a.js'],
        '[project]/apps/web/src/app/error': ['static/chunks/err.js'],
        '[project]/apps/web/src/app/lab/page': ['static/chunks/a.js', 'static/chunks/b.js'],
      }),
    );
    assert.equal(parsed.route, '/lab');
    assert.deepEqual([...parsed.files], ['static/chunks/a.js', 'static/chunks/b.js']);
    assert.equal(
      parseClientManifest(manifest('/page', { '[project]/apps/web/src/app/page': ['x.js'] })).route,
      '/',
    );
  });

  it('reads /_global-error, whose only entry is global-error', () => {
    const parsed = parseClientManifest(
      manifest('/_global-error/page', { '[project]/apps/web/src/app/global-error': ['static/chunks/g.js'] }),
    );
    assert.deepEqual([...parsed.files], ['static/chunks/g.js']);
  });

  it('refuses a manifest it cannot read', () => {
    assert.throws(() => parseClientManifest('export default {}'), /not a client reference manifest/u);
    assert.throws(() => parseClientManifest(manifest('/lab/page', {})), /lists no entry files/u);
  });

  it('finds the chunk list of each worker a chunk spawns', () => {
    const text =
      'a,64511,e=>{e.v(e.r(10914).f("static/chunks/turbopack-worker-1hrsqshz0gfey.js",' +
      '["static/chunks/09vmpeb_9su_7.js","static/chunks/2860klx3xvlg-.js"]))},b';
    assert.deepEqual(workerChunkLists(text), [
      {
        worker: 'static/chunks/turbopack-worker-1hrsqshz0gfey.js',
        files: ['static/chunks/09vmpeb_9su_7.js', 'static/chunks/2860klx3xvlg-.js'],
      },
    ]);
    assert.deepEqual(workerChunkLists('no workers here'), []);
  });
});

describe('readBuild', () => {
  it('reads a chunk in a nested directory and every page the route manifest names', () => {
    const dir = mkdtempSync(join(tmpdir(), 'prl-bundle-audit-'));
    try {
      const write = (path, text) => {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), text);
      };
      write('BUILD_ID', 'test');
      write('build-manifest.json', JSON.stringify({ rootMainFiles: ['static/chunks/runtime.js'] }));
      write(
        'app-path-routes-manifest.json',
        JSON.stringify({ '/lab/page': '/lab', '/icon.svg/route': '/icon.svg' }),
      );
      write(
        'server/app/lab/page_client-reference-manifest.js',
        `globalThis.__RSC_MANIFEST = {};\nglobalThis.__RSC_MANIFEST["/lab/page"] = ${JSON.stringify({
          entryJSFiles: { '[project]/apps/web/src/app/lab/page': ['static/chunks/nested/lab.js'] },
        })};\n`,
      );
      write('static/chunks/runtime.js', 'runtime');
      write('static/chunks/nested/lab.js', 'lab');
      const build = readBuild(dir);
      assert.deepEqual(build.expectedRoutes, ['/lab']);
      assert.deepEqual(build.routes.get('/lab'), ['static/chunks/runtime.js', 'static/chunks/nested/lab.js']);
      assert.deepEqual([...build.chunks.keys()].sort(), [
        'static/chunks/nested/lab.js',
        'static/chunks/runtime.js',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the audit runs without anybody remembering it', () => {
  it('`pnpm run build` ends by running it, so the verify build gate and every CI build fail on a leak', () => {
    const scripts = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).scripts;
    assert.ok(scripts.build.endsWith('&& pnpm run test:bundle'), scripts.build);
    assert.equal(scripts['test:bundle'], 'node scripts/client-bundle-audit.mjs');
  });
});

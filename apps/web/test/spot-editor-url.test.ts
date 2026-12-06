/**
 * Save and Duplicate must move to `?id=<spot>` through the router: Next's `history.replaceState` passes its
 * own state through without updating the page that Back restores. `SpotEditor.tsx` imports `@prl/ui` and
 * JSX, so its wiring is read, not run.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const source = readFileSync(join(SRC, 'components', 'SpotEditor.tsx'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//gu, '')
  .replace(/^\s*\/\/.*$/gmu, '');

/** The body of one `const name = (...) => { ... };` handler inside the component. */
function handler(code: string, name: string): string {
  const start = code.indexOf(`const ${name} = (): void => {`);
  assert.ok(start >= 0, `no ${name} handler in SpotEditor.tsx`);
  const end = code.indexOf('\n  };\n', start);
  assert.ok(end > start, `the ${name} handler has no end`);
  return code.slice(start, end);
}

function routedUrl(code: string): void {
  assert.match(
    code,
    /import \{ usePathname, useRouter \} from 'next\/navigation';/u,
    'the editor does not import the router',
  );
  assert.doesNotMatch(code, /history\.(?:replaceState|pushState)/u, 'the URL changes behind the router');
  const helper = /const showSpotUrl = \(id: string\): void =>\s*router\.replace\(([^;]*)\);/u.exec(code);
  assert.ok(helper !== null, 'no showSpotUrl that goes through router.replace');
  assert.match(
    helper[1] ?? '',
    /^`\$\{pathname\}\?\$\{new URLSearchParams\(\{ id \}\)\}`, \{ scroll: false \}$/u,
    'showSpotUrl does not replace the query with ?id= alone, without scrolling',
  );
  for (const name of ['save', 'duplicate']) {
    assert.match(handler(code, name), /showSpotUrl\(next\.saved\.id\);/u, `${name} does not move to ?id=`);
  }
}

describe('the spot editor changes its URL through the router', () => {
  it('read a non-empty editor', () => {
    assert.ok(source.length > 10_000, 'SpotEditor.tsx read as nearly empty');
  });

  it('moves to ?id=<spot> after Save and Duplicate with router.replace, never history.replaceState', () => {
    routedUrl(source);
  });

  it('refuses the replaceState it replaced', () => {
    const old = source.replace(
      /const showSpotUrl = \(id: string\): void =>\s*router\.replace\([^;]*\);/u,
      "const showSpotUrl = (id: string): void => window.history.replaceState(window.history.state, '', id);",
    );
    assert.notEqual(old, source, 'the negative control changed nothing');
    assert.throws(() => routedUrl(old), assert.AssertionError);
  });
});

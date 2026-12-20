import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const guide = readFileSync(new URL('../../docs/production/oracle-demo.md', import.meta.url), 'utf8');
const script = readFileSync(new URL('./prl-demo.sh', import.meta.url), 'utf8');

function bashBlocks(text) {
  return [...text.matchAll(/^```bash\n([\s\S]*?)^```$/gm)].map((match) => match[1]);
}

test('every command the guide asks for is one line that sets no variable', () => {
  const blocks = bashBlocks(guide);
  assert.ok(blocks.length >= 10, 'a sweep of nothing is not a pass');
  for (const block of blocks) {
    const lines = block.split('\n').filter((line) => line.trim() !== '');
    assert.equal(lines.length, 1, block);
    // A pasted assignment is shell state, which is what the scripts replaced.
    assert.doesNotMatch(lines[0], /(^|[;&|]\s*)(export\s+)?[A-Za-z_][A-Za-z0-9_]*=/, lines[0]);
    assert.doesNotMatch(lines[0], /\\$/, lines[0]);
  }
});

test('sections are numbered once each, in order', () => {
  const numbers = [...guide.matchAll(/^## (\d+)\. /gm)].map((match) => Number(match[1]));
  assert.ok(numbers.length >= 5, 'a sweep of nothing is not a pass');
  assert.deepEqual(
    numbers,
    numbers.map((_, index) => index + 1),
  );
});

test('each prl-demo.sh subcommand in the guide is one the script accepts', () => {
  const dispatch = script.slice(script.lastIndexOf('case "$cmd" in'));
  const accepted = new Set([...dispatch.matchAll(/^ {2}([a-z]+)\)$/gm)].map((match) => match[1]));
  const used = [...guide.matchAll(/prl-demo\.sh" ([a-z]+)/g)].map((match) => match[1]);
  assert.ok(used.length >= 6, 'a sweep of nothing is not a pass');
  for (const name of used) assert.ok(accepted.has(name), name);
  for (const name of ['status', 'setup', 'publish', 'pause', 'resume', 'rollback', 'backup', 'logs']) {
    assert.ok(used.includes(name), `the guide never runs ${name}`);
  }
});

test('the guide names the service URL and the reconnect command', () => {
  assert.match(guide, /`http:\/\/proxy:8080`/);
  assert.match(guide, /After a reconnect, `status` prints the running release/);
});

test('the guide says where a dropped session writes, how to prune, and how to keep demo.env', () => {
  assert.match(guide, /hangup\.log/);
  assert.match(guide, /prl-demo\.sh" prune --apply$/m);
  assert.match(
    guide,
    /^ssh your-oracle-ssh-alias 'cat "\$\{PRL_DEMO_HOME:-\$HOME\/prl-demo\}\/demo\.env"' \| pbcopy$/m,
  );
  assert.match(guide, /brew install trivy/);
  assert.match(guide, /\(go-live\.md\)/);
});

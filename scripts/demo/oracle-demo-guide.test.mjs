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
  const accepted = new Set([...dispatch.matchAll(/^ {2}([a-z-]+)\)$/gm)].map((match) => match[1]));
  const used = [...guide.matchAll(/prl-demo\.sh ([a-z-]+)/g)].map((match) => match[1]);
  assert.ok(used.length >= 6, 'a sweep of nothing is not a pass');
  for (const name of used) assert.ok(accepted.has(name), name);
  const wanted = ['status', 'setup', 'publish', 'pause', 'resume', 'rollback', 'backup', 'logs', 'prune'];
  for (const name of [...wanted, 'restore-env', 'discard-database']) {
    assert.ok(used.includes(name), `the guide never runs ${name}`);
  }
});

test('the guide names the service URL and the reconnect command', () => {
  assert.match(guide, /`http:\/\/proxy:8080`/);
  assert.match(guide, /After a reconnect, `status` prints the running release/);
});

test('the guide says where a dropped session writes, how to prune, and how to keep demo.env', () => {
  assert.match(guide, /hangup\.log/);
  assert.match(guide, /prl-demo\.sh prune --apply$/m);
  assert.match(guide, /^ssh your-oracle-ssh-alias 'cat ~\/prl-demo\/demo\.env' \| pbcopy$/m);
  assert.match(guide, /brew install trivy/);
  assert.match(guide, /\(go-live\.md\)/);
});

test('the guide names the demo home one way, and puts files back only through restore-env', () => {
  const lines = bashBlocks(guide).map((block) => block.trim());
  const scripted = lines.filter((line) => line.includes('prl-demo.sh'));
  assert.ok(scripted.length >= 10, 'a sweep of nothing is not a pass');
  for (const line of scripted) assert.match(line, /(^|')bash ~\/prl-demo\/prl-demo\.sh /, line);
  assert.doesNotMatch(guide, /PRL_DEMO_HOME:-/);
  assert.doesNotMatch(guide, /cat >/);
  assert.ok(
    lines.includes("pbpaste | ssh your-oracle-ssh-alias 'bash ~/prl-demo/prl-demo.sh restore-env'"),
    'the restore-env line',
  );
  for (const line of lines.filter((entry) => entry.startsWith('pbpaste'))) {
    assert.match(line, /prl-demo\.sh restore-env( tunnel\.env)?'$/, line);
  }
  // Both scripts print the same form, so a copied next: line matches the guide.
  assert.match(script, /^RUN='run: bash ~\/prl-demo\/prl-demo\.sh'$/m);
  const release = readFileSync(new URL('./demo-release.sh', import.meta.url), 'utf8');
  assert.match(release, /^printf 'bash ~\/prl-demo\/prl-demo\.sh %s %s\\n'/m);
});

test('the guide says what pause reads and where restore-env keeps the old file', () => {
  assert.doesNotMatch(guide, /reads no file/);
  assert.match(guide, /It reads `demo\.env` only after the stop/);
  assert.match(guide, /If it cannot create its lock file, it still\s+pauses\./);
  assert.match(guide, /keeps the old one as `demo\.env\.before-restore`/);
  assert.match(script, /before-restore/);
});

test('the guide says one thing about which printed line to copy', () => {
  const copies = [...guide.matchAll(/[Cc]opy (the [^.]*?line[^.]*)\./g)].map((match) => match[1]);
  assert.ok(
    copies.some((text) => /under `next:`/.test(text)),
    copies.join('\n'),
  );
  assert.doesNotMatch(guide, /[Cc]opy the new `next:` line/);
});

test('the guide checks Docker starts at boot, and says what setup publishes', () => {
  assert.ok(bashBlocks(guide).some((block) => block.trim() === 'systemctl is-enabled docker'));
  // systemd refuses to enable a masked unit.
  assert.match(guide, /If it says `masked`, run `sudo systemctl unmask docker`\s+first/);
  assert.match(guide, /operator and contact are\s+published on `\/terms` and `\/privacy`/);
  assert.match(guide, /turn off Handoff/);
});

test('the connector is checked before the route, and uptime alerts watch /ready and the pages', () => {
  const publish = guide.indexOf('bash ~/prl-demo/prl-demo.sh publish');
  const route = guide.indexOf('Add route → Published application');
  assert.ok(publish !== -1 && route !== -1, 'a sweep of nothing is not a pass');
  assert.ok(publish < route, 'the route is added before the connector has run');
  assert.match(guide, /request `https:\/\/<your hostname>\/api\/v1\/ready` every 5 minutes/);
  // nginx sends / to the web container, which /api/v1/ready never touches.
  assert.match(guide, /and `https:\/\/<your hostname>\/`\s+every 5 minutes too/);
  assert.match(guide, /run pause, wait for both\s+alerts, then run resume/);
  // pause does not stop on a damaged demo.env, so the guide must not say every command does.
  assert.doesNotMatch(guide, /every command that reads the file\s+stops/);
});

test('the guide names the flag that ships an older release, as the Mac script spells it', () => {
  const release = readFileSync(new URL('./demo-release.sh', import.meta.url), 'utf8');
  assert.match(guide, /put `--older-release` before the alias/);
  assert.match(release, /\[ "\$1" = --older-release \]/);
});

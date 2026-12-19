import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./make-demo-nginx.py', import.meta.url));
const staging = readFileSync(new URL('../../deploy/staging/nginx.conf', import.meta.url), 'utf8');
const dir = mkdtempSync(join(tmpdir(), 'prl-demo-nginx-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const EDGE = {
  PRL_DEMO_EDGE_SUBNET: '172.30.245.0/29',
  PRL_DEMO_PROXY_IP: '172.30.245.3',
  PRL_DEMO_CONNECTOR_IP: '172.30.245.2',
};

let envFiles = 0;
// A missing python3 must fail here, not skip: the guide runs this generator on the VPS.
function render(input, edge = EDGE) {
  const env = join(dir, `demo-${envFiles++}.env`);
  const lines = Object.entries(edge).map(([key, value]) => `${key}=${value}`);
  writeFileSync(env, ['PRL_STAGING_API_DB_PASSWORD=not-read', ...lines, ''].join('\n'));
  const result = spawnSync('python3', [script, env], { input, encoding: 'utf8' });
  assert.ifError(result.error);
  return result;
}

function blocks(config) {
  const uncommented = config.replace(/#.*$/gm, '');
  let depth = 0;
  const opened = [];
  for (const match of uncommented.matchAll(/([^{};]*)([{}])/g)) {
    if (match[2] === '{') {
      depth += 1;
      opened.push(`${depth}:${match[1].trim()}`);
    } else {
      depth -= 1;
      assert.ok(depth >= 0, 'a closing brace without an opening one');
    }
  }
  assert.equal(depth, 0, 'unbalanced braces');
  return opened;
}

test('the staging config renders with a plain-HTTP listener and every routing and header rule kept', () => {
  const result = render(staging);
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stdout.split('\n').map((line) => line.trim());
  for (const directive of [
    'pid /tmp/nginx.pid;',
    'listen 8080;',
    'set_real_ip_from 172.30.245.2;',
    'real_ip_header CF-Connecting-IP;',
    'if ($realip_remote_addr !~ "^(172[.]30[.]245[.]2|127[.]0[.]0[.]1)$") { return 403; }',
    'access_log /dev/stdout prl_privacy;',
    'proxy_hide_header Strict-Transport-Security;',
    'add_header Strict-Transport-Security "max-age=31536000" always;',
    'map $http_upgrade $connection_upgrade {',
    'proxy_http_version 1.1;',
    'proxy_set_header Host $http_host;',
    'proxy_set_header X-Real-IP $remote_addr;',
    'proxy_set_header X-Forwarded-For $remote_addr;',
    'proxy_set_header X-Forwarded-Proto https;',
    'proxy_set_header X-Forwarded-Host $http_host;',
    'proxy_set_header Upgrade $http_upgrade;',
    'proxy_set_header Connection $connection_upgrade;',
    'proxy_read_timeout 3600s;',
    'proxy_intercept_errors off;',
    'location = /api/v1/auth/oidc/callback {',
    'location /api/ {',
    'location /ws {',
    'location / {',
  ]) {
    assert.equal(lines.filter((line) => line === directive).length, 1, directive);
  }
  assert.deepEqual(
    lines.filter((line) => line.startsWith('listen ')),
    ['listen 8080;'],
  );
  assert.doesNotMatch(result.stdout, /^\s*(?:ssl_\w+|http2) /m);
  assert.doesNotMatch(result.stdout, /X-Forwarded-Proto \$scheme/);
  const opened = blocks(result.stdout);
  assert.deepEqual(
    opened.filter((name) => /^[12]:/.test(name)),
    [
      '1:events',
      '1:http',
      '2:map $remote_addr $prl_client_net',
      '2:map $http_user_agent $prl_ua_class',
      '2:map $http_upgrade $connection_upgrade',
      '2:server',
    ],
  );
  // The peer check must sit inside the one server block, ahead of every location.
  assert.deepEqual(
    opened.filter((name) => name.startsWith('3:')).map((name) => name.split(' ')[0]),
    ['3:if', '3:location', '3:location', '3:location', '3:location'],
  );
});

test('the connector address in demo.env drives both peer checks', () => {
  const result = render(staging, {
    ...EDGE,
    PRL_DEMO_EDGE_SUBNET: '10.23.45.0/29',
    PRL_DEMO_PROXY_IP: '10.23.45.6',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /PRL_DEMO_CONNECTOR_IP must be a host address in 10\.23\.45\.0\/29/);

  const moved = render(staging, {
    PRL_DEMO_EDGE_SUBNET: '10.23.45.0/29',
    PRL_DEMO_PROXY_IP: '10.23.45.6',
    PRL_DEMO_CONNECTOR_IP: '10.23.45.2',
  });
  assert.equal(moved.status, 0, moved.stderr);
  assert.match(moved.stdout, /set_real_ip_from 10\.23\.45\.2;/);
  assert.ok(moved.stdout.includes('"^(10[.]23[.]45[.]2|127[.]0[.]0[.]1)$") { return 403; }'));
  assert.doesNotMatch(moved.stdout, /172\.30\.245|172\[\.\]30/);
});

for (const [name, edge] of [
  ['the gateway', { ...EDGE, PRL_DEMO_CONNECTOR_IP: '172.30.245.1' }],
  ['the broadcast address', { ...EDGE, PRL_DEMO_PROXY_IP: '172.30.245.7' }],
  ['the proxy address', { ...EDGE, PRL_DEMO_CONNECTOR_IP: '172.30.245.3' }],
  ['a missing subnet', { PRL_DEMO_PROXY_IP: '172.30.245.3', PRL_DEMO_CONNECTOR_IP: '172.30.245.2' }],
]) {
  test(`refuses an edge network that gives a fixed address ${name}`, () => {
    const result = render(staging, edge);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /not-read/);
  });
}

for (const [original, replacement] of [
  ['pid /tmp/nginx.pid;', 'pid /tmp/other.pid;'],
  ['  server {', '  server  {'],
  ['    listen 8443 ssl;', '    listen 9443 ssl;'],
  ['    proxy_hide_header Strict-Transport-Security;', '    proxy_hide_header X-Other;'],
  ['    proxy_set_header X-Forwarded-Proto $scheme;', '    proxy_set_header X-Forwarded-Proto http;'],
]) {
  test(`refuses a staging config whose ${original.trim()} directive changed`, () => {
    const changed = staging.replace(`\n${original}\n`, `\n${replacement}\n`);
    assert.notEqual(changed, staging);
    const result = render(changed);
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(`expected exactly one nginx directive: ${original.trim()}`));
    assert.equal(result.stdout, '');
  });
}

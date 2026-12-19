import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CONNECTOR_IP_KEY,
  NGINX_CONF_TARGET,
  PROXY_IP_KEY,
  PROXY_PORT,
  SUBNET_KEY,
} from './make-demo-nginx.mjs';

const script = fileURLToPath(new URL('./make-demo-nginx.mjs', import.meta.url));
const staging = readFileSync(new URL('../../deploy/staging/nginx.conf', import.meta.url), 'utf8');
const dir = mkdtempSync(join(tmpdir(), 'prl-demo-nginx-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const EDGE = {
  [SUBNET_KEY]: '172.30.245.0/29',
  [PROXY_IP_KEY]: '172.30.245.3',
  [CONNECTOR_IP_KEY]: '172.30.245.2',
};

let envFiles = 0;
function render(input, edge = EDGE, options = {}) {
  const env = join(dir, `demo-${envFiles++}.env`);
  const lines = Object.entries(edge).map(([key, value]) =>
    options.quote ? `${key}="${value}"` : `${key}=${value}`,
  );
  writeFileSync(env, ['PRL_STAGING_API_DB_PASSWORD=not-read', ...lines, ''].join('\n'));
  const result = spawnSync(process.execPath, [script, env], { input, encoding: 'utf8' });
  assert.ifError(result.error);
  return result;
}

function refused(input, edge, message) {
  const result = render(input, edge);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  if (typeof message === 'string') assert.ok(result.stderr.includes(message), result.stderr);
  else assert.match(result.stderr, message);
  assert.doesNotMatch(result.stderr, /not-read/);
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

function spliceBefore(text, marker, insertion) {
  const at = text.indexOf(marker);
  assert.notEqual(at, -1, marker);
  return text.slice(0, at) + insertion + text.slice(at);
}

test('the staging config renders with a plain-HTTP listener and every routing and header rule kept', () => {
  const result = render(staging);
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stdout.split('\n').map((line) => line.trim());
  for (const directive of [
    'pid /tmp/nginx.pid;',
    `listen ${PROXY_PORT};`,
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
    [`listen ${PROXY_PORT};`],
  );
  assert.deepEqual(
    lines.filter((line) => line.startsWith('set_real_ip_from ')),
    ['set_real_ip_from 172.30.245.2;'],
  );
  assert.deepEqual(
    lines.filter((line) => line.startsWith('real_ip_header ')),
    ['real_ip_header CF-Connecting-IP;'],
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
  refused(
    staging,
    {
      ...EDGE,
      [SUBNET_KEY]: '10.23.45.0/29',
      [PROXY_IP_KEY]: '10.23.45.6',
    },
    /PRL_DEMO_CONNECTOR_IP must be a host address in 10\.23\.45\.0\/29/,
  );

  const moved = render(staging, {
    [SUBNET_KEY]: '10.23.45.0/29',
    [PROXY_IP_KEY]: '10.23.45.6',
    [CONNECTOR_IP_KEY]: '10.23.45.2',
  });
  assert.equal(moved.status, 0, moved.stderr);
  assert.match(moved.stdout, /set_real_ip_from 10\.23\.45\.2;/);
  assert.ok(moved.stdout.includes('"^(10[.]23[.]45[.]2|127[.]0[.]0[.]1)$") { return 403; }'));
  assert.doesNotMatch(moved.stdout, /172\.30\.245|172\[\.\]30/);
});

test('the overlay uses the generator constants for keys, port and mount', () => {
  const overlay = readFileSync(new URL('../../deploy/demo/demo.yaml', import.meta.url), 'utf8');
  for (const key of [SUBNET_KEY, PROXY_IP_KEY, CONNECTOR_IP_KEY]) {
    assert.match(overlay, new RegExp(`\\$\\{${key}:\\?\\}`));
  }
  assert.match(overlay, new RegExp(`http://127\\.0\\.0\\.1:${PROXY_PORT}/api/v1/ready`));
  assert.match(overlay, new RegExp(`\\./demo-nginx\\.conf:${NGINX_CONF_TARGET.replaceAll('/', '\\/')}:ro`));
  const result = render(staging);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`listen ${PROXY_PORT};`));
});

const NOT_A_HOST = /must be a host address in 172\.30\.245\.0\/29 other than the gateway 172\.30\.245\.1/;

for (const [name, edge, message] of [
  [
    'the gateway',
    { ...EDGE, [CONNECTOR_IP_KEY]: '172.30.245.1' },
    new RegExp(`PRL_DEMO_CONNECTOR_IP ${NOT_A_HOST.source}`),
  ],
  [
    'the broadcast address',
    { ...EDGE, [PROXY_IP_KEY]: '172.30.245.7' },
    new RegExp(`PRL_DEMO_PROXY_IP ${NOT_A_HOST.source}`),
  ],
  [
    'the network address',
    { ...EDGE, [CONNECTOR_IP_KEY]: '172.30.245.0' },
    new RegExp(`PRL_DEMO_CONNECTOR_IP ${NOT_A_HOST.source}`),
  ],
  [
    'the proxy address',
    { ...EDGE, [CONNECTOR_IP_KEY]: '172.30.245.3' },
    /PRL_DEMO_PROXY_IP and PRL_DEMO_CONNECTOR_IP must differ/,
  ],
  [
    'a missing subnet',
    { [PROXY_IP_KEY]: '172.30.245.3', [CONNECTOR_IP_KEY]: '172.30.245.2' },
    /demo\.env is missing PRL_DEMO_EDGE_SUBNET/,
  ],
  [
    'an unparseable address',
    { ...EDGE, [SUBNET_KEY]: 'not-a-cidr' },
    /demo\.env has an invalid edge address: 'not-a-cidr' does not appear to be an IPv4 or IPv6 network/,
  ],
]) {
  test(`refuses an edge network that gives ${name}`, () => {
    refused(staging, edge, message);
  });
}

test('accepts quoted edge addresses', () => {
  const result = render(
    staging,
    {
      [SUBNET_KEY]: '10.23.45.0/29',
      [PROXY_IP_KEY]: '10.23.45.6',
      [CONNECTOR_IP_KEY]: '10.23.45.2',
    },
    { quote: true },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /set_real_ip_from 10\.23\.45\.2;/);
});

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
    refused(changed, EDGE, `expected exactly one nginx directive: ${original.trim()}`);
  });
}

test('refuses a duplicated anchor', () => {
  const duplicated = spliceBefore(staging, '  server {\n', '  server {\n');
  refused(duplicated, EDGE, /expected exactly one nginx directive: server \{/);
});

test('refuses anchors that are out of order', () => {
  const hstsLine = '    proxy_hide_header Strict-Transport-Security;\n';
  const listenLine = '    listen 8443 ssl;\n';
  const reordered = staging.replace(hstsLine, '').replace(listenLine, `${hstsLine}${listenLine}`);
  assert.notEqual(reordered, staging);
  refused(reordered, EDGE, /nginx directives are out of order/);
});

test('refuses a commented copy of an anchor ahead of the real line', () => {
  const commented = spliceBefore(staging, 'pid /tmp/nginx.pid;\n', '# pid /tmp/nginx.pid;\n');
  refused(commented, EDGE, /nginx directive is not anchored to its own line: pid \/tmp\/nginx\.pid;/);
});

test('refuses an indented copy of an anchor ahead of the real line', () => {
  const indented = spliceBefore(staging, 'pid /tmp/nginx.pid;\n', '  pid /tmp/nginx.pid;\n');
  refused(indented, EDGE, /nginx directive is not anchored to its own line: pid \/tmp\/nginx\.pid;/);
});

test('refuses a directive before pid', () => {
  refused(`worker_processes 2;\n${staging}`, EDGE, /unexpected directive before pid: worker_processes 2;/);
});

test('refuses an add_header in the replaced server region', () => {
  const changed = spliceBefore(
    staging,
    '    proxy_hide_header Strict-Transport-Security;\n',
    '    add_header X-Frame-Options "DENY" always;\n',
  );
  refused(changed, EDGE, /unexpected directive before Strict-Transport-Security: add_header /);
});

test('refuses a location in the replaced server region', () => {
  const changed = spliceBefore(staging, '    server_name _;\n', '    location = /metrics { return 404; }\n');
  refused(
    changed,
    EDGE,
    /unexpected directive before Strict-Transport-Security: location = \/metrics \{ return 404; \}/,
  );
});

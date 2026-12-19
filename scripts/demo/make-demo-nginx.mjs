import { readFileSync, realpathSync } from 'node:fs';
import { BlockList, isIPv4 } from 'node:net';
import { pathToFileURL } from 'node:url';

// deploy/demo/demo.yaml repeats the edge keys and the listen port. The test fails when the copies drift.
// prl-allow-secret: edge setting name, not a credential
export const SUBNET_KEY = 'PRL_DEMO_EDGE_SUBNET';
export const PROXY_IP_KEY = 'PRL_DEMO_PROXY_IP';
// prl-allow-secret: edge setting name, not a credential
export const CONNECTOR_IP_KEY = 'PRL_DEMO_CONNECTOR_IP';
export const PROXY_PORT = 8080;

const EDGE_KEYS = [SUBNET_KEY, PROXY_IP_KEY, CONNECTOR_IP_KEY];
const PID = 'pid /tmp/nginx.pid;';
const SERVER = '  server {';
const LISTEN = '    listen 8443 ssl;';
const HSTS = '    proxy_hide_header Strict-Transport-Security;';
const FORWARDED = '    proxy_set_header X-Forwarded-Proto $scheme;';

function die(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function unquote(value) {
  return value.trim().replace(/^['"]+|['"]+$/g, '');
}

function readEdgeValues(envText) {
  const values = {};
  for (const line of envText.split('\n')) {
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq);
    if (!EDGE_KEYS.includes(key)) continue;
    values[key] = unquote(line.slice(eq + 1));
  }
  return values;
}

function parseIpv4(text) {
  // isIPv4 rejects a leading zero, an octet above 255 and anything that is not four dotted decimals.
  if (!isIPv4(text)) throw new Error(`'${text}' is not an IPv4 address`);
  const octets = text.split('.').map((part) => Number(part));
  return ((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0;
}

function formatIp(ip) {
  return [(ip >>> 24) & 255, (ip >>> 16) & 255, (ip >>> 8) & 255, ip & 255].join('.');
}

function parseNetwork(text) {
  const slash = text.indexOf('/');
  const addr = slash === -1 ? '' : text.slice(0, slash);
  const prefixText = slash === -1 ? '' : text.slice(slash + 1);
  // A missing slash leaves the prefix empty, and a second slash is not all digits.
  if (!/^(0|[1-9]\d*)$/.test(prefixText)) throw new Error(`'${text}' is not an IPv4 network`);
  const prefix = Number(prefixText);
  let ip;
  try {
    ip = parseIpv4(addr);
  } catch {
    throw new Error(`'${text}' is not an IPv4 network`);
  }
  // addSubnet is what rejects a prefix outside 0..32. A hand-written bound would drift from it.
  try {
    new BlockList().addSubnet(addr, prefix, 'ipv4');
  } catch {
    throw new Error(`'${text}' is not an IPv4 network`);
  }
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  // addSubnet masks host bits and accepts the network. The recorded subnet has to be the network address.
  if ((ip & ~mask) >>> 0 !== 0) throw new Error(`${text} has host bits set`);
  const network = (ip & mask) >>> 0;
  const broadcast = (network | (~mask >>> 0)) >>> 0;
  return { text: `${formatIp(network)}/${prefix}`, network, broadcast, prefix };
}

// Docker keeps the first host as the gateway. A /31 has no second host beside it, and a /32 has none.
function gatewayOf(subnet) {
  if (subnet.prefix >= 31) return undefined;
  return (subnet.network + 1) >>> 0;
}

function isUsableHost(subnet, ip) {
  const gateway = gatewayOf(subnet);
  return ip > gateway && ip < subnet.broadcast;
}

function edgeNetwork(envText) {
  // Names keys rather than values: demo.env holds secrets.
  const values = readEdgeValues(envText);
  const missing = EDGE_KEYS.filter((key) => !values[key]);
  if (missing.length > 0) die(`demo.env is missing ${missing.join(', ')}`);
  let subnet;
  let proxy;
  let connector;
  try {
    subnet = parseNetwork(values[SUBNET_KEY]);
    proxy = parseIpv4(values[PROXY_IP_KEY]);
    connector = parseIpv4(values[CONNECTOR_IP_KEY]);
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'invalid';
    die(`demo.env has an invalid edge address: ${detail}`);
  }
  const gateway = gatewayOf(subnet);
  if (gateway === undefined) die(`demo.env has an invalid edge address: ${subnet.text} has no gateway`);
  for (const [key, address] of [
    [PROXY_IP_KEY, proxy],
    [CONNECTOR_IP_KEY, connector],
  ]) {
    if (!isUsableHost(subnet, address)) {
      die(`${key} must be a host address in ${subnet.text} other than the gateway ${formatIp(gateway)}`);
    }
  }
  if (proxy === connector) die(`${PROXY_IP_KEY} and ${CONNECTOR_IP_KEY} must differ`);
  return connector;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function directiveOffset(config, directive) {
  const exact = [...config.matchAll(new RegExp(`^${escapeRegExp(directive)}$`, 'gm'))];
  if (exact.length !== 1) die(`expected exactly one nginx directive: ${directive.trim()}`);
  // A comment or a different indent contains the same text. An unanchored match would slice there.
  const loose = [...config.matchAll(new RegExp(escapeRegExp(directive), 'g'))];
  if (loose.length !== 1) die(`nginx directive is not anchored to its own line: ${directive.trim()}`);
  return exact[0].index;
}

function uncommentedLines(region) {
  const lines = [];
  for (const raw of region.split('\n')) {
    const line = raw.replace(/#.*/, '').trim();
    if (line !== '') lines.push(line);
  }
  return lines;
}

function isReplacedTlsDirective(line) {
  if (line === 'listen 8443 ssl;' || line === 'http2 on;' || line === 'server_name _;') return true;
  // One directive only. A second semicolon would be another directive, dropped with this region.
  return /^ssl_[A-Za-z0-9_]+\s+[^;]*;$/.test(line);
}

function assertDiscarded(beforePid, replaced) {
  // Those slices are not copied. Anything else in them would disappear from the public config.
  for (const line of uncommentedLines(beforePid)) die(`unexpected directive before pid: ${line}`);
  for (const line of uncommentedLines(replaced)) {
    if (!isReplacedTlsDirective(line)) die(`unexpected directive before Strict-Transport-Security: ${line}`);
  }
}

function edgeBlock(connector) {
  const peer = formatIp(connector).replaceAll('.', '[.]');
  return [
    SERVER,
    '    # Generated by scripts/demo/make-demo-nginx.mjs: only the connector and local checks may connect.',
    `    listen ${PROXY_PORT};`,
    '    server_name _;',
    `    set_real_ip_from ${formatIp(connector)};`,
    '    real_ip_header CF-Connecting-IP;',
    `    if ($realip_remote_addr !~ "^(${peer}|127[.]0[.]0[.]1)$") { return 403; }`,
    '',
    '',
  ].join('\n');
}

function makeConfig(config, connector) {
  const pid = directiveOffset(config, PID);
  const block = directiveOffset(config, SERVER);
  const tls = directiveOffset(config, LISTEN);
  const hsts = directiveOffset(config, HSTS);
  const proto = directiveOffset(config, FORWARDED);
  // Slicing at these offsets drops or repeats a section when an anchor moves.
  if (!(pid < block && block < tls && tls < hsts && hsts < proto)) die('nginx directives are out of order');
  assertDiscarded(config.slice(0, pid), config.slice(block + SERVER.length, hsts));
  return (
    config.slice(pid, block) +
    edgeBlock(connector) +
    config.slice(hsts, proto) +
    '    proxy_set_header X-Forwarded-Proto https;' +
    config.slice(proto + FORWARDED.length)
  );
}

function main() {
  if (process.argv.length !== 3) {
    die('usage: make-demo-nginx.mjs DEMO_ENV < nginx.conf > demo-nginx.conf');
  }
  const connector = edgeNetwork(readFileSync(process.argv[2], 'utf8'));
  process.stdout.write(makeConfig(readFileSync(0, 'utf8'), connector));
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main();
}

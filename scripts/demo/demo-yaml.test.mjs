import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { repo, writePrivateEnv } from './demo-test-harness.mjs';

const overlayPath = path.join(repo, 'deploy/demo/demo.yaml');
const overlay = readFileSync(overlayPath, 'utf8');

// Every service that runs a release image, and the two that publish a host port in staging.
const LOCAL_IMAGES = ['api', 'web', 'connector', 'migrate'];
const UNPUBLISHED = ['postgres', 'proxy'];

// Each mutation removes one guard. A check that still passes on any of them is decoration.
const MUTATIONS = [
  [
    'postgres keeps its staging port',
    (text) => text.replace(/(postgres:\n {4})ports: !reset \[\]/, '$1ports: []'),
  ],
  ['proxy keeps its staging port', (text) => text.replace(/(proxy:\n) {4}ports: !reset \[\]\n/, '$1')],
  [
    'enrolment is enforced',
    (text) => text.replace('PRL_ENROLMENT_REQUIRED: "off"', 'PRL_ENROLMENT_REQUIRED: "enforced"'),
  ],
  ['the api may pull', (text) => text.replace(/(api:\n {4})pull_policy: never/, '$1pull_policy: always')],
  ['the web may pull', (text) => text.replace(/(web:\n) {4}pull_policy: never\n/, '$1')],
];

// The overlay's own text, read without a YAML library: one block per two-space service key.
function serviceBlocks(text) {
  const body = text.slice(
    text.indexOf('\nservices:\n') + '\nservices:\n'.length,
    text.indexOf('\nnetworks:\n'),
  );
  const blocks = {};
  let name = null;
  for (const line of body.split('\n')) {
    const header = line.match(/^ {2}([a-z]+):$/);
    if (header) {
      name = header[1];
      blocks[name] = [];
    } else if (name !== null) {
      blocks[name].push(line);
    }
  }
  return blocks;
}

function textProblems(text) {
  const blocks = serviceBlocks(text);
  const problems = [];
  if (Object.keys(blocks).length < 6) problems.push(`only ${Object.keys(blocks).length} services read`);
  for (const name of UNPUBLISHED) {
    if (!(blocks[name] ?? []).includes('    ports: !reset []')) problems.push(`${name} ports not reset`);
  }
  for (const name of LOCAL_IMAGES) {
    if (!(blocks[name] ?? []).includes('    pull_policy: never')) problems.push(`${name} may pull`);
  }
  if (!(blocks.api ?? []).includes('      PRL_ENROLMENT_REQUIRED: "off"'))
    problems.push('api enrolment not off');
  return problems;
}

test('the overlay text resets both ports, never pulls, and turns enrolment off', () => {
  assert.deepEqual(textProblems(overlay), []);
  for (const [label, mutate] of MUTATIONS) {
    const mutated = mutate(overlay);
    assert.notEqual(mutated, overlay, `${label}: the mutation did not apply`);
    assert.notDeepEqual(textProblems(mutated), [], label);
  }
});

function composeAvailable() {
  const result = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' });
  return result.status === 0;
}

// A release directory as install lays it out, so ../../tunnel.env resolves as it does on the VPS.
function mergedConfig(demoYaml) {
  const home = mkdtempSync(path.join(tmpdir(), 'prl-yaml-'));
  try {
    writePrivateEnv(home);
    const dir = path.join(home, 'releases', 'rel-a');
    mkdirSync(dir, { recursive: true });
    cpSync(path.join(repo, 'docker-compose.staging.yml'), path.join(dir, 'docker-compose.staging.yml'));
    writeFileSync(path.join(dir, 'demo.yaml'), demoYaml);
    writeFileSync(path.join(dir, 'images.env'), 'PRL_API_IMAGE=example-api:x\nPRL_WEB_IMAGE=example-web:x\n');
    const args = ['compose', '-p', 'prl-yaml-check', '--project-directory', dir];
    args.push('--env-file', path.join(dir, 'images.env'), '--env-file', path.join(home, 'demo.env'));
    args.push('-f', path.join(dir, 'docker-compose.staging.yml'), '-f', path.join(dir, 'demo.yaml'));
    args.push('--profile', '*', 'config', '--format', 'json');
    // Staging's own pull_policy is ${PRL_PULL_POLICY:-never}; the overlay must win over a set one.
    const env = { ...process.env, PRL_PULL_POLICY: 'always' };
    const result = spawnSync('docker', args, { encoding: 'utf8', env });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function mergedProblems(config) {
  const services = config.services ?? {};
  const problems = [];
  if (Object.keys(services).length < 6) problems.push(`only ${Object.keys(services).length} services merged`);
  for (const [name, service] of Object.entries(services)) {
    if ((service.ports ?? []).length > 0) problems.push(`${name} publishes ${JSON.stringify(service.ports)}`);
  }
  for (const name of LOCAL_IMAGES) {
    if (services[name]?.pull_policy !== 'never')
      problems.push(`${name} pull_policy ${services[name]?.pull_policy}`);
  }
  if (services.api?.environment?.PRL_ENROLMENT_REQUIRED !== 'off') problems.push('api enrolment not off');
  return problems;
}

test('the merged compose config publishes no port, never pulls, and turns enrolment off', (t) => {
  // Docker Compose merges !reset, so only the merged result proves the staging ports are gone.
  if (!composeAvailable()) {
    t.skip('SKIPPED: docker compose is not installed, so the merged demo config was not checked');
    return;
  }
  assert.deepEqual(mergedProblems(mergedConfig(overlay)), []);
  for (const [label, mutate] of MUTATIONS) {
    assert.notDeepEqual(mergedProblems(mergedConfig(mutate(overlay))), [], label);
  }
});

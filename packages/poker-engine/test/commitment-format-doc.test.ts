/**
 * Keeps docs/production/deck-commitment-format.md true. `checkFormatDoc` rebuilds the tree and walks
 * every proof from the page's own tables with node:crypto alone, so a stated width, tag, pairing or
 * step order that the engine does not use fails here.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DECK_SIZE } from '../src/cards.ts';
import {
  COMMITMENT_VERSION,
  commitToDeckOrder,
  type DeckReveal,
  LEAF_COUNT,
  PROOF_LENGTH,
  type RevealedCard,
  revealEverything,
  revealPositions,
  SALT_BYTES,
  verifyDeckReveal,
} from '../src/commitment.ts';
import { applyAction, startHand } from '../src/machine.ts';
import { call, check, config, deal, fold, play, stackedDeck, testRandom } from './helpers.ts';

const REPO = new URL('../../../', import.meta.url);
const DOC_PATH = 'docs/production/deck-commitment-format.md';
const ENGINE_SRC = 'packages/poker-engine/src/';

interface Row {
  readonly field: string;
  readonly bytes: number | 'variable';
  readonly value: string;
}

const sha256 = (bytes: Buffer): Buffer => createHash('sha256').update(bytes).digest();

function section(doc: string, heading: string): string {
  const start = doc.indexOf(`\n${heading}\n`);
  if (start < 0) return '';
  const rest = doc.slice(start + heading.length + 2);
  const level = heading.split(' ')[0] ?? '##';
  const end = rest.search(new RegExp(`\\n#{1,${level.length}} `, 'u'));
  return end < 0 ? rest : rest.slice(0, end);
}

const cells = (line: string): string[] =>
  line
    .slice(1, -1)
    .split('|')
    .map((cell) => cell.trim());

/** Every table in the text, as its header and its body rows. */
function tables(text: string): { header: string[]; rows: string[][] }[] {
  const out: { header: string[]; rows: string[][] }[] = [];
  let current: string[] = [];
  for (const line of [...text.split('\n'), '']) {
    if (line.startsWith('|')) {
      current.push(line);
      continue;
    }
    if (current.length > 0) {
      const [header = '', ...body] = current.filter((row) => !/^\|\s*-/u.test(row));
      out.push({ header: cells(header), rows: body.map(cells) });
      current = [];
    }
  }
  return out;
}

const tableRows = (text: string): string[][] => tables(text)[0]?.rows ?? [];

function tableHeaded(text: string, first: string): string[][] {
  const found = tables(text).filter((table) => table.header[0] === first);
  if (found.length !== 1) throw new Error(`expected one table headed ${first}, found ${found.length}`);
  return found[0]?.rows ?? [];
}

function layout(doc: string, heading: string): Row[] {
  return tableRows(section(doc, heading)).map(([, field = '', bytes = '', value = '']) => ({
    field,
    bytes: bytes === 'variable' ? 'variable' : Number(bytes),
    value,
  }));
}

function fenced(text: string, info: string): string[] {
  return [...text.matchAll(new RegExp(`\`\`\`${info}\\n([\\s\\S]*?)\`\`\``, 'gu'))].map((m) => m[1] ?? '');
}

function keyed(block: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of block.split('\n')) {
    const at = line.indexOf(': ');
    if (at > 0) out.set(line.slice(0, at), line.slice(at + 2));
  }
  return out;
}

const numbers = (text: string | undefined): number[] =>
  (text ?? '').trim() === '' ? [] : (text ?? '').split(', ').map(Number);

function uint(value: number, width: number): Buffer {
  const out = Buffer.alloc(width);
  let rest = value;
  for (let i = width - 1; i >= 0; i--) {
    out[i] = rest % 256;
    rest = Math.floor(rest / 256);
  }
  if (rest !== 0) throw new Error(`${value} does not fit in ${width} bytes`);
  return out;
}

interface Inputs {
  readonly context: string;
  readonly position: number;
  readonly salt?: Buffer | undefined;
  readonly card?: number | undefined;
  readonly left?: Buffer | undefined;
  readonly right?: Buffer | undefined;
}

/** The bytes the page says to hash, built only from what its rows state. */
function preimage(rows: readonly Row[], inputs: Inputs): Buffer {
  const context = Buffer.from(inputs.context, 'utf8');
  const fixed = (row: Row, bytes: Buffer): Buffer => {
    if (row.bytes !== bytes.length)
      throw new Error(`${row.field} is ${bytes.length} bytes, page says ${row.bytes}`);
    return bytes;
  };
  return Buffer.concat(
    rows.map((row) => {
      const width = row.bytes === 'variable' ? 0 : row.bytes;
      switch (row.field) {
        case 'tag':
          return uint(Number.parseInt(/`0x([0-9a-f]+)`/u.exec(row.value)?.[1] ?? 'x', 16), width);
        case 'domain':
          return fixed(row, Buffer.from(/`([^`]+)`/u.exec(row.value)?.[1] ?? '', 'utf8'));
        case 'context length':
          return uint(context.length, width);
        case 'context':
          return context;
        case 'position':
          return uint(inputs.position, width);
        case 'salt':
          return fixed(row, inputs.salt ?? Buffer.alloc(0));
        case 'card':
          return uint(inputs.card ?? -1, width);
        case 'left':
          return fixed(row, inputs.left ?? Buffer.alloc(0));
        case 'right':
          return fixed(row, inputs.right ?? Buffer.alloc(0));
        default:
          throw new Error(`the page names a field this check does not know: ${row.field}`);
      }
    }),
  );
}

type Child = (k: number) => number;
type Step = 'current first' | 'sibling first';

interface Spec {
  readonly cardLeaf: Row[];
  readonly paddingLeaf: Row[];
  readonly node: Row[];
  readonly constants: Map<string, string>;
  readonly left: Child;
  readonly right: Child;
  readonly steps: Readonly<Record<'even' | 'odd', Step>>;
  readonly refusals: string[];
}

function child(cell: string): Child {
  const match = /^`(\d+)k(?: \+ (\d+))?`$/u.exec(cell);
  if (match === null) throw new Error(`cannot read the child index ${cell}`);
  const [, times = '', plus = '0'] = match;
  return (k) => Number(times) * k + Number(plus);
}

function readSteps(rows: readonly string[][]): Record<'even' | 'odd', Step> {
  const steps = new Map<string, Step>();
  for (const [parity = '', next = ''] of rows) {
    const step: Step | undefined =
      next === '`node(current, sibling)`'
        ? 'current first'
        : next === '`node(sibling, current)`'
          ? 'sibling first'
          : undefined;
    if (step === undefined || steps.has(parity)) throw new Error(`cannot read the proof step ${parity}`);
    steps.set(parity, step);
  }
  const even = steps.get('even');
  const odd = steps.get('odd');
  if (even === undefined || odd === undefined || steps.size !== 2)
    throw new Error('the proof table must give exactly one step for even and one for odd');
  return { even, odd };
}

function readSpec(doc: string): Spec {
  const pairing = tableHeaded(section(doc, '## Tree'), 'Node');
  const [node, left = '', right = ''] = pairing[0] ?? [];
  if (pairing.length !== 1 || node !== '`k`') throw new Error('cannot read the pairing table');
  const proof = section(doc, '## Proof');
  return {
    cardLeaf: layout(doc, '### Card leaf'),
    paddingLeaf: layout(doc, '### Padding leaf'),
    node: layout(doc, '### Internal node'),
    constants: new Map(
      tableRows(section(doc, '## Constants')).map(([name = '', value = '']) => [
        name,
        value.replaceAll('`', ''),
      ]),
    ),
    left: child(left),
    right: child(right),
    steps: readSteps(tableHeaded(proof, '`i`')),
    refusals: tableHeaded(proof, '#').map(([, , reason = '']) => reason.replaceAll('`', '')),
  };
}

function independentRoot(spec: Spec, context: string, deck: readonly number[], salts: readonly Buffer[]) {
  const leafCount = Number(spec.constants.get('leaf count'));
  if (!Number.isInteger(Math.log2(leafCount)))
    throw new Error(`leaf count ${leafCount} is not a power of two`);
  const leaves: Buffer[] = [];
  for (let position = 0; position < leafCount; position++) {
    leaves.push(
      sha256(
        position < deck.length
          ? preimage(spec.cardLeaf, { context, position, salt: salts[position], card: deck[position] })
          : preimage(spec.paddingLeaf, { context, position }),
      ),
    );
  }
  let level = leaves;
  while (level.length > 1) {
    const next: Buffer[] = [];
    for (let k = 0; k < level.length / 2; k++) {
      const pair = { left: level[spec.left(k)], right: level[spec.right(k)] };
      next.push(sha256(preimage(spec.node, { context, position: 0, ...pair })));
    }
    level = next;
  }
  return { leaves, root: level[0]?.toString('hex') ?? '' };
}

/** How many of the reveal's cards walk to its root by the page's steps. */
function independentlyProved(spec: Spec, reveal: DeckReveal): number {
  const { context, root } = reveal.commitment;
  return reveal.cards.filter((entry) => {
    const salt = Buffer.from(entry.saltHex, 'hex');
    let hash = sha256(preimage(spec.cardLeaf, { context, position: entry.index, salt, card: entry.card }));
    let index = entry.index;
    for (const siblingHex of entry.proof) {
      const sibling = Buffer.from(siblingHex, 'hex');
      const step = spec.steps[index % 2 === 0 ? 'even' : 'odd'];
      const [left, right] = step === 'current first' ? [hash, sibling] : [sibling, hash];
      hash = sha256(preimage(spec.node, { context, position: 0, left, right }));
      index = Math.floor(index / 2);
    }
    return hash.toString('hex') === root;
  }).length;
}

/** The reasons `verifyDeckReveal` can refuse with, in source order, each value written as `…`. */
function engineRefusals(): string[] {
  const source = readFileSync(new URL(`${ENGINE_SRC}commitment.ts`, REPO), 'utf8');
  const start = source.indexOf('export function verifyDeckReveal');
  const body = source.slice(start, source.indexOf('\n}\n', start));
  return [...body.matchAll(/reason: (?:`([^`]*)`|'([^']*)')/gu)].map((m) =>
    (m[1] ?? m[2] ?? '').replaceAll(/\$\{[^}]*\}/gu, '…'),
  );
}

const templateRegex = (template: string): RegExp =>
  new RegExp(`^${template.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&').replaceAll('…', '.+')}$`, 'u');

/** `name`, `name` (`file.ts:N`) or `name` in `file.ts:N`: line N must mention it, so it cannot drift. */
function citationProblems(doc: string): { problems: string[]; checked: number } {
  const problems: string[] = [];
  let checked = 0;
  for (const match of doc.matchAll(/`([A-Za-z_]\w*)`(?:,?\s+|\s+\(|\s+in\s+)`([\w./-]+\.ts):(\d+)`/gu)) {
    const [, name = '', file = '', line = ''] = match;
    const path = new URL(file.includes('/') ? file : `${ENGINE_SRC}${file}`, REPO);
    if (!existsSync(path)) {
      problems.push(`${file} does not exist`);
      continue;
    }
    const text = readFileSync(path, 'utf8').split('\n')[Number(line) - 1] ?? '';
    checked += 1;
    if (!text.includes(name)) problems.push(`${file}:${line} does not mention ${name}`);
  }
  return { problems, checked };
}

function exampleSalts(recipe: string, count: number): Buffer[] {
  const label = /"([^"]+)" ‖ decimal i/u.exec(recipe)?.[1];
  if (label === undefined) throw new Error(`cannot read the salt recipe: ${recipe}`);
  return Array.from({ length: count }, (_unused, i) => sha256(Buffer.from(`${label}${i}`, 'utf8')));
}

/** Every disagreement between the page and the engine. Empty means the page is true. */
function checkFormatDoc(doc: string): string[] {
  const problems: string[] = [];
  try {
    const spec = readSpec(doc);
    for (const [name, rows] of [
      ['card leaf', spec.cardLeaf],
      ['padding leaf', spec.paddingLeaf],
      ['internal node', spec.node],
    ] as const) {
      if (rows.length === 0) problems.push(`read no ${name} rows`);
    }

    const expected: Record<string, string> = {
      hash: 'sha256',
      version: COMMITMENT_VERSION,
      'salt bytes': String(SALT_BYTES),
      'deck size': String(DECK_SIZE),
      'leaf count': String(LEAF_COUNT),
      'proof length': String(PROOF_LENGTH),
    };
    for (const [name, value] of Object.entries(expected)) {
      const stated = spec.constants.get(name);
      if (stated !== value)
        problems.push(`constant ${name}: page says ${String(stated)}, engine has ${value}`);
    }

    const refusals = engineRefusals();
    if (refusals.length === 0) problems.push('read no refusals from verifyDeckReveal');
    if (JSON.stringify(spec.refusals) !== JSON.stringify(refusals))
      problems.push(`refusals: page lists ${spec.refusals.join(' | ')}, engine has ${refusals.join(' | ')}`);

    const example = keyed(fenced(section(doc, '## Worked example'), 'text')[0] ?? '');
    const context = example.get('context') ?? '';
    const multiplier = Number(/\((\d+) × i\) mod 52/u.exec(example.get('deck') ?? '')?.[1]);
    const deck = Array.from({ length: DECK_SIZE }, (_unused, i) => (multiplier * i) % DECK_SIZE);
    const salts = exampleSalts(example.get('salt') ?? '', DECK_SIZE);

    const ours = independentRoot(spec, context, deck, salts);
    const engine = commitToDeckOrder(context, deck, Buffer.concat(salts));
    const leaf0 = preimage(spec.cardLeaf, { context, position: 0, salt: salts[0], card: deck[0] });
    const stated: [string, string][] = [
      ['leaf 0 preimage', leaf0.toString('hex')],
      ['leaf 0', ours.leaves[0]?.toString('hex') ?? ''],
      ['padding leaf 52', ours.leaves[52]?.toString('hex') ?? ''],
      ['root', ours.root],
    ];
    for (const [name, computed] of stated) {
      if (example.get(name) !== computed)
        problems.push(`example ${name}: page says ${example.get(name)}, the tables give ${computed}`);
    }
    if (engine.commitment.root !== ours.root)
      problems.push(`the tables give root ${ours.root}, the engine commits to ${engine.commitment.root}`);

    // The example exists to show the step for an odd position, so an empty or even-only one is refused.
    const claimed = numbers(example.get('revealed positions'));
    if (!claimed.some((index) => index % 2 === 1))
      problems.push(`the example claims positions [${claimed}], which include no odd one`);
    const json = fenced(section(doc, '## Worked example'), 'json')[0] ?? '';
    const revealed = JSON.parse(json) as DeckReveal;
    const indices = revealed.cards.map((card) => card.index);
    if (JSON.stringify(indices) !== JSON.stringify(claimed))
      problems.push(`the example reveal proves [${indices}], the page claims [${claimed}]`);
    assert.deepEqual(revealed, revealPositions(engine.commitment, engine.secret, indices));
    if (!verifyDeckReveal(revealed).ok) problems.push('the engine does not verify the example reveal');
    if (independentlyProved(spec, revealed) !== claimed.length)
      problems.push('the tables do not verify the example reveal');

    const dealt = deal({ stacks: [100, 100, 100] });
    for (const [name, commitment, secret] of [
      ['example deck', engine.commitment, engine.secret],
      ['dealt hand', dealt.state.commitment, dealt.secret],
    ] as const) {
      const proved = independentlyProved(spec, revealEverything(commitment, secret));
      if (proved !== DECK_SIZE) problems.push(`the tables prove ${proved} of 52 positions of the ${name}`);
    }

    const citations = citationProblems(doc);
    problems.push(...citations.problems);
    if (citations.checked < 21) problems.push(`checked only ${citations.checked} citations`);
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
  return problems;
}

function problemsOf(check: () => void): string[] {
  try {
    check();
    return [];
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
}

function checkContext(doc: string): string[] {
  return problemsOf(() => {
    const template = /The context is the string `([^`]+)`/u.exec(doc)?.[1] ?? '';
    const { state } = deal({ stacks: [100, 100] });
    const rendered = template
      .replace('{roomId}', state.roomId)
      .replace('{handNumber}', String(state.handNumber))
      .replace('{handId}', state.handId);
    assert.equal(state.commitment.context, rendered);
  });
}

const holesOf = (text: string | undefined): Record<string, number[]> =>
  Object.fromEntries(
    (text ?? '').split('; ').map((part) => {
      const [seat = '', positions = ''] = part.replace('seat ', '').split(' = ');
      return [seat, numbers(positions)];
    }),
  );

/** Seats in the order their first hole card was dealt. */
const dealOrderOf = (holes: Readonly<Record<number, readonly number[]>>): number[] =>
  Object.entries(holes)
    .sort(([, a], [, b]) => (a[0] ?? 0) - (b[0] ?? 0))
    .map(([seat]) => Number(seat));

function checkPositions(doc: string): string[] {
  const [live = '', dead = ''] = fenced(section(doc, '## Which positions a hand deals and reveals'), 'text');
  return problemsOf(() => {
    const block = keyed(live);
    const deck = stackedDeck({ 1: 'AhAd', 2: 'KhKd', 0: '7c8d' }, [1, 2, 0], 'Qh 5s 2c 4d 9h');
    const { state } = deal({
      stacks: [200, 200, 200],
      buttonSeat: 0,
      config: { maxSeats: 3 },
      fixedDeck: deck,
    });
    assert.deepEqual(holesOf(block.get('hole positions')), state.holeCardPositions);
    assert.deepEqual(numbers(block.get('deal order')), dealOrderOf(state.holeCardPositions));

    let current = play(state, [fold(0), call(1), check(2)]);
    while (current.street !== 'complete' && current.toAct !== null)
      current = applyAction(current, current.toAct, { type: 'check' }).state;
    assert.deepEqual(current.boardPositions, numbers(block.get('board positions')));
    assert.deepEqual(
      current.result?.reveal.cards.map((card) => card.index),
      numbers(block.get('revealed positions')),
    );
  }).concat(
    problemsOf(() => {
      const block = keyed(dead);
      const dealtIn = numbers(block.get('dealt in'));
      const sittingOut = numbers(block.get('sitting out'));
      const broke = numbers(block.get('no chips'));
      const button = Number(block.get('button'));
      const [smallBlindSeat = -1, bigBlindSeat = -1] = numbers(block.get('blinds'));
      assert.ok(dealtIn.length >= 3 && sittingOut.length > 0 && broke.length > 0, 'the example is too small');
      assert.ok(![...dealtIn, ...sittingOut, ...broke].includes(button), 'the button seat is not empty');
      const { state } = startHand({
        handId: 'h1',
        roomId: 'r1',
        handNumber: 1,
        config: config({ maxSeats: 6 }),
        buttonSeat: button,
        blinds: { smallBlindSeat, bigBlindSeat },
        seats: [
          ...dealtIn.map((seat) => ({ seat, playerId: `p${seat}`, stack: 200 })),
          ...sittingOut.map((seat) => ({ seat, playerId: `p${seat}`, stack: 200, sittingOut: true })),
          ...broke.map((seat) => ({ seat, playerId: `p${seat}`, stack: 0 })),
        ],
        random: testRandom(1),
      });
      assert.deepEqual(holesOf(block.get('hole positions')), state.holeCardPositions);
      assert.deepEqual(numbers(block.get('deal order')), dealOrderOf(state.holeCardPositions));
    }),
  );
}

const DOC = readFileSync(new URL(DOC_PATH, REPO), 'utf8');
const checkDoc = (doc: string): string[] => [
  ...checkFormatDoc(doc),
  ...checkContext(doc),
  ...checkPositions(doc),
];

test('the format page agrees with the engine, byte for byte', () => {
  assert.deepEqual(checkFormatDoc(DOC), []);
});

test('the context is the template the page states', () => {
  assert.deepEqual(checkContext(DOC), []);
});

test('the dealt and revealed positions are the ones the page lists, dead button included', () => {
  assert.deepEqual(checkPositions(DOC), []);
});

test('each refusal the engine gives is reachable and stops at the card that broke it', () => {
  const { state, secret } = deal({ stacks: [100, 100] });
  const base = revealPositions(state.commitment, secret, [1, 2]);
  const [good, next] = base.cards as [RevealedCard, RevealedCard];
  const upper = (hex: string): string => {
    assert.notEqual(hex.toUpperCase(), hex, 'a hash with no letters cannot be made uppercase');
    return hex.toUpperCase();
  };
  const second = (change: Partial<RevealedCard>): DeckReveal => ({
    ...base,
    cards: [good, { ...next, ...change }],
  });
  const commitment = (change: Record<string, string>): DeckReveal =>
    ({ ...base, commitment: { ...base.commitment, ...change } }) as DeckReveal;
  const fixtures: [DeckReveal, number[]][] = [
    [commitment({ version: 'prl-deck-v1' }), []],
    [commitment({ algorithm: 'sha512' }), []],
    [commitment({ root: upper(base.commitment.root) }), []],
    [second({ index: DECK_SIZE }), [good.index]],
    [second(good), [good.index]],
    [second({ card: DECK_SIZE }), [good.index]],
    [second({ card: good.card }), [good.index]],
    [second({ saltHex: upper(next.saltHex) }), [good.index]],
    [second({ proof: next.proof.slice(1) }), [good.index]],
    [second({ proof: [upper(next.proof[0] ?? ''), ...next.proof.slice(1)] }), [good.index]],
    [second({ saltHex: good.saltHex }), [good.index]],
  ];
  const refusals = engineRefusals();
  assert.equal(fixtures.length, refusals.length, 'every refusal needs a fixture');
  for (const [i, [reveal, verifiedIndices]] of fixtures.entries()) {
    const result = verifyDeckReveal(reveal);
    assert.match(result.reason ?? '', templateRegex(refusals[i] ?? ''), `fixture ${i + 1}`);
    assert.deepEqual(
      { ok: result.ok, verifiedIndices: result.verifiedIndices },
      { ok: false, verifiedIndices },
    );
  }
  assert.deepEqual(verifyDeckReveal({ ...base, cards: [] }), { ok: true, verifiedIndices: [] });
});

test('a page with one wrong byte, width, tag or rule is caught (NEGATIVE CONTROL)', () => {
  const refusalRows = tableHeaded(section(DOC, '## Proof'), '#').map((row) => `| ${row.join(' | ')} |\n`);
  const mutations: [string, string | RegExp, string][] = [
    [
      'position width',
      '| 5 | position | 4 | the position in the deck, 0 to 51',
      '| 5 | position | 2 | the position in the deck, 0 to 51',
    ],
    ['padding tag', '| 1 | tag | 1 | `0x02` |', '| 1 | tag | 1 | `0x03` |'],
    [
      'field order',
      '| 6 | salt | 32 | the salt for that position |\n| 7 | card | 1 | the card id, 0 to 51 |',
      '| 7 | card | 1 | the card id, 0 to 51 |\n| 6 | salt | 32 | the salt for that position |',
    ],
    ['root', 'root: 2ac2', 'root: 3ac2'],
    [
      'context length width',
      '| 3 | context length | 4 | the number of bytes in the UTF-8 context (',
      '| 3 | context length | 2 | the number of bytes in the UTF-8 context (',
    ],
    ['citation', '`LEAF_COUNT`, `commitment.ts:27`', '`LEAF_COUNT`, `commitment.ts:28`'],
    ['wrapped citation', 'build-review.ts:313`', 'build-review.ts:314`'],
    ['proof length', '| proof length | `6` |', '| proof length | `5` |'],
    ['pairing', '| `k` | `2k` | `2k + 1` |', '| `k` | `2k + 1` | `2k` |'],
    [
      'proof step',
      '| even | `node(current, sibling)` |\n| odd | `node(sibling, current)` |',
      '| even | `node(sibling, current)` |\n| odd | `node(current, sibling)` |',
    ],
    ['missing proof step', '| odd | `node(sibling, current)` |\n', ''],
    ['empty worked reveal', /"cards": \[[\s\S]*?\n {2}\]/u, '"cards": []'],
    ['unclaimed worked reveal', 'revealed positions: 1\n', 'revealed positions: \n'],
    ['context template', '`{roomId}:{handNumber}:{handId}`', '`{roomId}:{handId}:{handNumber}`'],
    ['live deal order', 'deal order: 1, 2, 0', 'deal order: 0, 1, 2'],
    ['dead button dealt', 'deal order: 1, 2, 3', 'deal order: 1, 2, 3, 0'],
    ...refusalRows.map((row): [string, string, string] => [`refusal ${row.slice(2, 4).trim()}`, row, '']),
  ];
  assert.equal(refusalRows.length, 11, 'the refusal table is not the one these controls were written for');
  assert.deepEqual(checkDoc(DOC), [], 'a control means nothing against a page that already fails');
  for (const [what, from, to] of mutations) {
    const mutated = DOC.replace(from, to);
    assert.notEqual(mutated, DOC, `the control for ${what} no longer matches the page`);
    assert.notDeepEqual(checkDoc(mutated), [], `a wrong ${what} passed`);
  }
  assert.notDeepEqual(checkDoc(''), [], 'an empty page passed');
});

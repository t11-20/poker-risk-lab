/**
 * Keeps docs/production/deck-commitment-format.md true. `checkFormatDoc` rebuilds the tree from the
 * page's own tables with node:crypto alone, so a stated width, tag or order that the engine does not
 * use changes the root and fails here.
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
  revealPositions,
  SALT_BYTES,
  verifyDeckReveal,
} from '../src/commitment.ts';
import { applyAction } from '../src/machine.ts';
import { call, check, deal, fold, play, stackedDeck } from './helpers.ts';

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

function tableRows(text: string): string[][] {
  return text
    .split('\n')
    .filter((line) => line.startsWith('|') && !/^\|\s*-/u.test(line))
    .slice(1)
    .map((line) =>
      line
        .slice(1, -1)
        .split('|')
        .map((cell) => cell.trim()),
    );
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

interface Spec {
  readonly cardLeaf: Row[];
  readonly paddingLeaf: Row[];
  readonly node: Row[];
  readonly constants: Map<string, string>;
}

function readSpec(doc: string): Spec {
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
    for (let i = 0; i < level.length; i += 2)
      next.push(sha256(preimage(spec.node, { context, position: 0, left: level[i], right: level[i + 1] })));
    level = next;
  }
  return { leaves, root: level[0]?.toString('hex') ?? '' };
}

function independentVerify(spec: Spec, reveal: DeckReveal): boolean {
  const { context, root } = reveal.commitment;
  return reveal.cards.every((entry) => {
    const salt = Buffer.from(entry.saltHex, 'hex');
    let hash = sha256(preimage(spec.cardLeaf, { context, position: entry.index, salt, card: entry.card }));
    let index = entry.index;
    for (const siblingHex of entry.proof) {
      const sibling = Buffer.from(siblingHex, 'hex');
      const [left, right] = index % 2 === 0 ? [hash, sibling] : [sibling, hash];
      hash = sha256(preimage(spec.node, { context, position: 0, left, right }));
      index = Math.floor(index / 2);
    }
    return hash.toString('hex') === root;
  });
}

/** `name`, `file.ts:N`: line N of that file must mention the name, so a citation cannot drift. */
function citationProblems(doc: string): { problems: string[]; checked: number } {
  const problems: string[] = [];
  let checked = 0;
  for (const match of doc.matchAll(/`([A-Za-z_]\w*)`,? `([\w./-]+\.ts):(\d+)`/gu)) {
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

    const json = fenced(section(doc, '## Worked example'), 'json')[0] ?? '';
    const revealed = JSON.parse(json) as DeckReveal;
    const indices = revealed.cards.map((card) => card.index);
    assert.deepEqual(revealed, revealPositions(engine.commitment, engine.secret, indices));
    if (!verifyDeckReveal(revealed).ok) problems.push('the engine does not verify the example reveal');
    if (!independentVerify(spec, revealed)) problems.push('the tables do not verify the example reveal');

    const citations = citationProblems(doc);
    problems.push(...citations.problems);
    if (citations.checked < 10) problems.push(`checked only ${citations.checked} citations`);
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
  return problems;
}

const DOC = readFileSync(new URL(DOC_PATH, REPO), 'utf8');

test('the format page agrees with the engine, byte for byte', () => {
  assert.deepEqual(checkFormatDoc(DOC), []);
});

test('the context is the template the page states', () => {
  const template = /The context is the string `([^`]+)`/u.exec(DOC)?.[1] ?? '';
  const { state } = deal({ stacks: [100, 100] });
  const rendered = template
    .replace('{roomId}', state.roomId)
    .replace('{handNumber}', String(state.handNumber))
    .replace('{handId}', state.handId);
  assert.equal(state.commitment.context, rendered);
});

test('the dealt and revealed positions are the ones the page lists, with no burn card', () => {
  const block = keyed(fenced(section(DOC, '## Which positions a hand deals and reveals'), 'text')[0] ?? '');
  const list = (key: string): number[] => (block.get(key) ?? '').split(', ').map(Number);
  const deck = stackedDeck({ 1: 'AhAd', 2: 'KhKd', 0: '7c8d' }, [1, 2, 0], 'Qh 5s 2c 4d 9h');
  const { state } = deal({
    stacks: [200, 200, 200],
    buttonSeat: 0,
    config: { maxSeats: 3 },
    fixedDeck: deck,
  });
  assert.deepEqual(list('deal order'), [1, 2, 0]);
  const holes = Object.fromEntries(
    (block.get('hole positions') ?? '').split('; ').map((part) => {
      const [seat = '', positions = ''] = part.replace('seat ', '').split(' = ');
      return [seat, positions.split(', ').map(Number)];
    }),
  );
  assert.deepEqual(holes, { 0: [2, 5], 1: [0, 3], 2: [1, 4] });
  assert.deepEqual(state.holeCardPositions, holes);

  let current = play(state, [fold(0), call(1), check(2)]);
  while (current.street !== 'complete' && current.toAct !== null)
    current = applyAction(current, current.toAct, { type: 'check' }).state;
  assert.deepEqual(current.boardPositions, list('board positions'));
  assert.deepEqual(
    current.result?.reveal.cards.map((card) => card.index),
    list('revealed positions'),
  );
});

test('a page with one wrong byte, width or tag is caught (NEGATIVE CONTROL)', () => {
  const mutations: [string, string, string][] = [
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
    ['proof length', '| proof length | `6` |', '| proof length | `5` |'],
  ];
  assert.deepEqual(checkFormatDoc(DOC), [], 'a control means nothing against a page that already fails');
  for (const [what, from, to] of mutations) {
    assert.ok(DOC.includes(from), `the control for ${what} no longer matches the page`);
    assert.notDeepEqual(checkFormatDoc(DOC.replace(from, to)), [], `a wrong ${what} passed`);
  }
  assert.notDeepEqual(checkFormatDoc(''), [], 'an empty page passed');
});

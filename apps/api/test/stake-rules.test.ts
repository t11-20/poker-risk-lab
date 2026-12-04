import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { createDeterministicRandomForTests, HandStateError, startHand } from '@prl/poker-engine';
import { AppError } from '../src/errors.ts';
import { validateRoomConfig } from '../src/repositories/rooms.ts';

interface Table {
  readonly smallBlind: number;
  readonly bigBlind: number;
  readonly ante: number;
  readonly maxSeats: number;
  readonly startingStack: number;
}

const COLUMNS: Readonly<Record<string, keyof Table>> = {
  small_blind: 'smallBlind',
  big_blind: 'bigBlind',
  ante: 'ante',
  max_seats: 'maxSeats',
  starting_stack: 'startingStack',
};

interface Check {
  readonly name: string;
  readonly columns: readonly (keyof Table)[];
  readonly holds: (table: Table) => boolean;
}

/**
 * The oracle is the database's own rule: every CHECK on `prl.rooms` over these columns, parsed out of
 * the migration rather than restated, so it shares no code with the engine or the API.
 */
function roomChecks(): readonly Check[] {
  const sql = readFileSync(new URL('../../../db/migrations/0001_initial.sql', import.meta.url), 'utf8');
  const checks: Check[] = [];
  for (const match of sql.matchAll(/CONSTRAINT (rooms_\w+) CHECK \(([^()]*)\)/g)) {
    const [, name = '', body = ''] = match;
    const operand = (text: string): ((table: Table) => number) | null => {
      const term = /^(\w+)(?: \* (\d+))?$/.exec(text.trim());
      if (term === null) return null;
      const [, word = '', factor] = term;
      const column = COLUMNS[word];
      const scale = factor === undefined ? 1 : Number(factor);
      if (column !== undefined) return (table) => table[column] * scale;
      return /^\d+$/.test(word) ? () => Number(word) * scale : null;
    };
    const between = /^(\w+) BETWEEN (\d+) AND (\d+)$/.exec(body.trim());
    const compare = /^(.+?) (>=|<=|>|<) (.+)$/.exec(body.trim());
    let holds: ((table: Table) => boolean) | null = null;
    if (between !== null) {
      const [, word = '', low = '', high = ''] = between;
      const value = operand(word);
      if (value !== null) holds = (table) => value(table) >= Number(low) && value(table) <= Number(high);
    } else if (compare !== null) {
      const [, left = '', op = '', right = ''] = compare;
      const a = operand(left);
      const b = operand(right);
      if (a !== null && b !== null) {
        holds = {
          '>=': (table: Table) => a(table) >= b(table),
          '<=': (table: Table) => a(table) <= b(table),
          '>': (table: Table) => a(table) > b(table),
          '<': (table: Table) => a(table) < b(table),
        }[op as '>=' | '<=' | '>' | '<'];
      }
    }
    if (holds === null) continue;
    const columns = Object.entries(COLUMNS)
      .filter(([word]) => new RegExp(`\\b${word}\\b`).test(body))
      .map(([, column]) => column);
    checks.push({ name, columns, holds });
  }
  return checks;
}

const CHECKS = roomChecks();
// The engine never sees a starting stack, so it answers to the checks that do not mention one.
const ENGINE_CHECKS = CHECKS.filter((check) => !check.columns.includes('startingStack'));

function failing(checks: readonly Check[], table: Table): string[] {
  return checks.filter((check) => !check.holds(table)).map((check) => check.name);
}

function deal(table: Table): void {
  startHand({
    handId: 'hand_grid',
    roomId: 'room_grid',
    handNumber: 1,
    buttonSeat: 0,
    random: createDeterministicRandomForTests(1),
    config: { ...table, actionTimeoutSeconds: 30 },
    seats: [
      { seat: 0, playerId: 'usr_a', stack: 1_000_000 },
      { seat: 1, playerId: 'usr_b', stack: 1_000_000 },
    ],
  });
}

function engineDeals(table: Table): boolean {
  try {
    deal(table);
    return true;
  } catch (error) {
    if (error instanceof HandStateError) return false;
    throw error;
  }
}

function apiFields(table: Table): Record<string, string> {
  try {
    validateRoomConfig({ name: 'Kitchen table', ownerUserId: 'usr_abcdefgh', ...table });
    return {};
  } catch (error) {
    if (error instanceof AppError && error.fields !== undefined) return { ...error.fields };
    throw error;
  }
}

function* grid(): Generator<Table> {
  for (let smallBlind = 0; smallBlind <= 20; smallBlind += 1)
    for (let bigBlind = 0; bigBlind <= 20; bigBlind += 1)
      for (let ante = -1; ante <= 20; ante += 1)
        for (let maxSeats = 1; maxSeats <= 7; maxSeats += 1) {
          for (const startingStack of new Set([0, 1, 40, bigBlind * 2 - 1, bigBlind * 2])) {
            yield { smallBlind, bigBlind, ante, maxSeats, startingStack };
          }
        }
}

describe('the stakes a table may hold', () => {
  it('reads every CHECK on the blinds, ante, seats and stack out of the migration', () => {
    assert.deepEqual(CHECKS.map((check) => check.name).sort(), [
      'rooms_ante_range',
      'rooms_ante_within_big_blind',
      'rooms_big_blind_above_small_blind',
      'rooms_big_blind_positive',
      'rooms_max_seats_range',
      'rooms_small_blind_positive',
      'rooms_stack_covers_blinds',
      'rooms_starting_stack_positive',
    ]);
  });

  it('no later migration alters or adds a stake CHECK, so 0001 is still the rule the database holds', () => {
    const folder = new URL('../../../db/migrations/', import.meta.url);
    const later = readdirSync(folder)
      .filter((file) => file.endsWith('.sql') && file !== '0001_initial.sql')
      .sort();
    assert.ok(later.length > 0, 'expected migrations after 0001 to read');
    const names = CHECKS.map((check) => check.name);
    for (const file of later) {
      const sql = readFileSync(new URL(file, folder), 'utf8');
      for (const name of names) {
        assert.ok(!sql.includes(name), `${file} names ${name}; read the effective rule, not only 0001`);
      }
      assert.ok(
        !/ALTER TABLE (prl\.)?rooms\b[^;]*\bCHECK\b/is.test(sql),
        `${file} adds a CHECK to prl.rooms; the stake oracle reads only 0001`,
      );
    }
  });

  it('the engine deals, and the API accepts, exactly what the database would hold', () => {
    const disagreements: string[] = [];
    const soleFailure = new Map<string, number>();
    const anyFailure = new Map<string, number>();
    let cases = 0;
    let dealt = 0;
    const engineAnswers = new Map<string, boolean>();
    for (const table of grid()) {
      cases += 1;
      const refusedBy = failing(CHECKS, table);
      for (const name of refusedBy) anyFailure.set(name, (anyFailure.get(name) ?? 0) + 1);
      if (refusedBy.length === 1) {
        const [only = ''] = refusedBy;
        soleFailure.set(only, (soleFailure.get(only) ?? 0) + 1);
      }
      const apiAccepts = Object.keys(apiFields(table)).length === 0;
      if (apiAccepts !== (refusedBy.length === 0)) {
        disagreements.push(`API ${apiAccepts ? 'accepts' : 'refuses'} ${JSON.stringify(table)}`);
      }
      const { startingStack: _stack, ...stakes } = table;
      const key = JSON.stringify(stakes);
      if (!engineAnswers.has(key)) {
        const deals = engineDeals(table);
        engineAnswers.set(key, deals);
        if (deals) dealt += 1;
        if (deals !== (failing(ENGINE_CHECKS, table).length === 0)) {
          disagreements.push(`engine ${deals ? 'deals' : 'refuses'} ${key}`);
        }
      }
    }
    assert.deepEqual(disagreements.slice(0, 10), [], `${disagreements.length} disagreements`);
    // A sweep that never reached a clause on its own proves nothing about that clause.
    assert.ok(cases > 200_000, `${cases} cases`);
    assert.ok(dealt > 9_000, `${dealt} deals`);
    // These two can never fail alone: a big blind above a positive small blind is positive, and a
    // stack of two positive big blinds is positive.
    const implied = new Set(['rooms_big_blind_positive', 'rooms_starting_stack_positive']);
    for (const check of CHECKS) {
      assert.ok(
        (anyFailure.get(check.name) ?? 0) >= 1_000,
        `${check.name} refused ${anyFailure.get(check.name)}`,
      );
      if (implied.has(check.name)) continue;
      const count = soleFailure.get(check.name) ?? 0;
      assert.ok(count >= 1_000, `${check.name} was the only refusal in ${count} cases`);
    }
  });

  it('refuses a fraction of a chip in a blind or the ante, examples the integer grid cannot reach', () => {
    const fractional: readonly Table[] = [
      { smallBlind: 1.5, bigBlind: 4, ante: 0, maxSeats: 2, startingStack: 1_000 },
      { smallBlind: 1, bigBlind: 2.5, ante: 0, maxSeats: 2, startingStack: 1_000 },
      { smallBlind: 1, bigBlind: 2, ante: 0.5, maxSeats: 2, startingStack: 1_000 },
    ];
    for (const table of fractional) {
      assert.equal(engineDeals(table), false, `engine, ${JSON.stringify(table)}`);
      assert.notDeepEqual(apiFields(table), {}, `API, ${JSON.stringify(table)}`);
    }
  });

  it('the engine refuses an unplayable table in the words the API sends the learner', () => {
    const unplayable: readonly [Table, string][] = [
      [{ smallBlind: 5, bigBlind: 5, ante: 0, maxSeats: 2, startingStack: 1_000 }, 'bigBlind'],
      [{ smallBlind: 5, bigBlind: 10, ante: 11, maxSeats: 2, startingStack: 1_000 }, 'ante'],
      [{ smallBlind: 0, bigBlind: 10, ante: 0, maxSeats: 2, startingStack: 1_000 }, 'smallBlind'],
    ];
    for (const [table, field] of unplayable) {
      const sentence = apiFields(table)[field];
      assert.ok(sentence !== undefined, `the API refuses ${field} of ${JSON.stringify(table)}`);
      assert.throws(
        () => deal(table),
        (error: unknown) =>
          error instanceof HandStateError && error.message.startsWith(`${field} ${sentence}`),
        `${field} ${sentence}`,
      );
    }
  });
});

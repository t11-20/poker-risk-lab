/**
 * Property P21: a hand-history cursor the API refused is page one and a sentence, not the error boundary.
 * The API refuses a cursor it did not mint with 400 `invalid_request` under `query.cursor` (the route) or
 * `querystring.cursor` (the schema); every other refusal must still reach the boundary. Those two
 * request-part prefixes are written here as `apps/api` spells them, not derived: nothing on the web side
 * can observe them. The field name is checked against the contract's schema; the other query fields
 * are read from it.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handListQuerySchema } from '@prl/contracts';
import { ApiRequestError, isRejectedCursor } from '../../src/lib/api.ts';

const STATUSES = [0, 400, 401, 404, 409, 500] as const;
const CODES = ['invalid_request', 'not_authenticated', 'not_found', 'transport', 'internal_error'] as const;

const FIELD = 'cursor';
const OTHER_FIELDS = Object.keys(handListQuerySchema.properties).filter((name) => name !== FIELD);
const CURSOR_KEYS = [`query.${FIELD}`, `querystring.${FIELD}`];
// Near misses: the other documented query fields, the cursor under another request part or unprefixed,
// and a longer name that starts with it.
const KEYS = [
  ...CURSOR_KEYS,
  ...OTHER_FIELDS.map((name) => `query.${name}`),
  `body.${FIELD}`,
  FIELD,
  `query.${FIELD}s`,
];

/** Each key absent, an own property, or present only on the prototype, which a response body never has. */
type KeyState = 'absent' | 'own' | 'inherited';
const STATES: readonly KeyState[] = ['absent', 'own', 'inherited'];

function fieldsFor(states: readonly KeyState[]): Record<string, string> {
  const inherited = Object.fromEntries(
    KEYS.filter((_, index) => states[index] === 'inherited').map((key) => [key, 'refused']),
  );
  const fields: Record<string, string> = Object.create(inherited);
  KEYS.forEach((key, index) => {
    if (states[index] === 'own') fields[key] = 'refused';
  });
  return fields;
}

test(`P21: an API refusal reads as a rejected cursor exactly when it is a 400 invalid_request whose own fields name a cursor key (proved (exhaustive over ${STATUSES.length} statuses x ${CODES.length} codes x no fields or each of the ${3 ** KEYS.length} absent, own or inherited assignments of ${KEYS.length} keys; the two cursor keys' prefixes copied from apps/api))`, () => {
  assert.ok(Object.hasOwn(handListQuerySchema.properties, FIELD), 'the hand list query documents a cursor');
  assert.ok(OTHER_FIELDS.length >= 3, `other documented query fields: ${OTHER_FIELDS.join(', ')}`);

  const reach = { cases: 0, rejected: 0, otherFieldOnly: 0, inheritedCursorOnly: 0 };
  for (const status of STATUSES) {
    for (const code of CODES) {
      for (let assignment = -1; assignment < 3 ** KEYS.length; assignment += 1) {
        const states =
          assignment < 0
            ? null
            : KEYS.map((_, index) => STATES[Math.floor(assignment / 3 ** index) % 3] ?? 'absent');
        const error = new ApiRequestError({
          message: 'refused',
          status,
          code: code as ApiRequestError['code'],
          ...(states === null ? {} : { fields: fieldsFor(states) }),
        });
        const stateOf = (key: string) => states?.[KEYS.indexOf(key)] ?? 'absent';
        const namesCursor = CURSOR_KEYS.some((key) => stateOf(key) === 'own');
        const refusal = status === 400 && code === 'invalid_request';
        const expected = refusal && namesCursor;
        assert.equal(isRejectedCursor(error), expected, `${status} ${code} ${JSON.stringify(states)}`);
        reach.cases += 1;
        if (expected) reach.rejected += 1;
        if (refusal && !namesCursor) {
          if (states?.some((state) => state === 'own')) reach.otherFieldOnly += 1;
          if (CURSOR_KEYS.some((key) => stateOf(key) === 'inherited')) reach.inheritedCursorOnly += 1;
        }
      }
    }
  }
  const others = 3 ** (KEYS.length - CURSOR_KEYS.length);
  assert.equal(reach.cases, STATUSES.length * CODES.length * (3 ** KEYS.length + 1));
  // Of the 9 states of the two cursor keys, 5 have at least one own; 3 more have one inherited and none own.
  assert.equal(reach.rejected, 5 * others, JSON.stringify(reach));
  assert.equal(reach.inheritedCursorOnly, 3 * others, JSON.stringify(reach));
  assert.ok(reach.otherFieldOnly >= others, JSON.stringify(reach));
  assert.equal(isRejectedCursor(new Error('query.cursor')), false, 'not an API refusal at all');
});

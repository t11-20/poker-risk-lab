/**
 * Property P21: a hand-history cursor the API refused is page one and a sentence, not the error boundary.
 * The API refuses a cursor it did not mint with 400 `invalid_request` under `query.cursor` (the route) or
 * `querystring.cursor` (the schema); every other refusal must still reach the boundary.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiRequestError, isRejectedCursor } from '../../src/lib/api.ts';

const STATUSES = [0, 400, 401, 404, 409, 500] as const;
const CODES = ['invalid_request', 'not_authenticated', 'not_found', 'transport', 'internal_error'] as const;
// Near misses of the two cursor keys, and keys every object inherits, so a lookup up the chain shows.
const KEYS = [
  'query.cursor',
  'querystring.cursor',
  'query.sort',
  'body.cursor',
  'query.cursors',
  'cursor',
  'constructor',
] as const;

test(`P21: an API refusal reads as a rejected cursor exactly when it is a 400 invalid_request naming a cursor field (proved (exhaustive over ${STATUSES.length} statuses x ${CODES.length} codes x no fields or each of the ${2 ** KEYS.length} sets of ${KEYS.length} keys))`, () => {
  const reach = { cases: 0, rejected: 0, otherFieldOnly: 0, inheritedKeyOnly: 0 };
  for (const status of STATUSES) {
    for (const code of CODES) {
      for (let mask = -1; mask < 2 ** KEYS.length; mask += 1) {
        const keys = mask < 0 ? null : KEYS.filter((_, bit) => (mask >> bit) & 1);
        const fields = keys === null ? undefined : Object.fromEntries(keys.map((key) => [key, 'refused']));
        const error = new ApiRequestError({
          message: 'refused',
          status,
          code: code as ApiRequestError['code'],
          ...(fields === undefined ? {} : { fields }),
        });
        const namesCursor = (keys ?? []).some(
          (key) => key === 'query.cursor' || key === 'querystring.cursor',
        );
        const expected = status === 400 && code === 'invalid_request' && namesCursor;
        assert.equal(isRejectedCursor(error), expected, `${status} ${code} ${JSON.stringify(keys)}`);
        reach.cases += 1;
        if (expected) reach.rejected += 1;
        if (status === 400 && code === 'invalid_request' && !namesCursor && (keys?.length ?? 0) > 0) {
          reach.otherFieldOnly += 1;
          if (keys?.length === 1 && keys[0] === 'constructor') reach.inheritedKeyOnly += 1;
        }
      }
    }
  }
  assert.equal(reach.cases, STATUSES.length * CODES.length * (2 ** KEYS.length + 1));
  assert.equal(reach.rejected, 96, 'refusals naming a cursor field: three quarters of the 128 sets');
  assert.ok(reach.otherFieldOnly >= 31 && reach.inheritedKeyOnly === 1, JSON.stringify(reach));
  assert.equal(isRejectedCursor(new Error('query.cursor')), false, 'not an API refusal at all');
});

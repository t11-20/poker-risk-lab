/**
 * Which failures of the scenario list the Lab index answers with its bundled copy, so its filters stay
 * on the page. A 429 rendered the route error boundary, which has no filters, and the keyboard gate
 * read that as a missing topic select.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ERROR_MESSAGES, ERROR_STATUS, type ErrorCode } from '@prl/contracts';
import { ApiRequestError } from '../src/lib/api.ts';
import { listFallsBackToBundle } from '../src/lib/lab-scenario-titles.ts';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src');

function fromEnvelope(code: ErrorCode): ApiRequestError {
  return new ApiRequestError({
    message: ERROR_MESSAGES[code],
    status: ERROR_STATUS[code],
    code,
    requestId: 'req-lab-index',
  });
}

describe('the Lab index fallback', () => {
  it('serves the bundled list when the service is busy or out of reach', () => {
    const served = [
      fromEnvelope('rate_limited'),
      fromEnvelope('service_unavailable'),
      new ApiRequestError({ message: 'down', status: 0, code: 'transport' }),
      new ApiRequestError({ message: 'bad gateway', status: 502, code: 'internal_error' }),
    ];
    for (const error of served) assert.equal(listFallsBackToBundle(error), true, error.code);
  });

  it('rethrows a wrong path, a refused reader and a server fault', () => {
    const rethrown: unknown[] = [
      fromEnvelope('content_not_found'),
      fromEnvelope('not_authenticated'),
      fromEnvelope('forbidden'),
      fromEnvelope('internal_error'),
      // Status 429 without the contract's code is not a rate limit this client can vouch for.
      new ApiRequestError({ message: 'odd', status: 429, code: 'internal_error' }),
      new Error('not an API error'),
    ];
    for (const error of rethrown) assert.equal(listFallsBackToBundle(error), false, String(error));
  });

  it('is the rule app/lab/page.tsx applies', () => {
    const source = readFileSync(join(SRC, 'app', 'lab', 'page.tsx'), 'utf8');
    assert.match(source, /if \(!listFallsBackToBundle\(error\)\) throw error;/u);
    assert.doesNotMatch(source, /isApiUnavailable/u, 'a second predicate here would decide apart from it');
  });
});

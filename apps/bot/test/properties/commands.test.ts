/**
 * Property P21: a bot command is answered only when it is one of the bot's own commands or aliases.
 * Every name an object inherits, as typed and as the parser lowercases it, is refused with the unknown
 * reply, without a throw (which the Telegram adapter treats as a broken table) and with a hand in
 * progress left exactly as it was.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NEW_SESSION, step } from '../../src/step.ts';
import { encodePress } from '../../src/view.ts';
import { testDeps } from '../helpers.ts';

const UNKNOWN = 'Use the buttons, or send /start for the menu.';
/** The menu a reader is shown, and the two spellings it also answers. */
const ANSWERED = new Set(['start', 'learn', 'quiz', 'define', 'about', 'help', 'menu']);

const inherited = [
  ...Object.getOwnPropertyNames(Object.prototype),
  ...Object.getOwnPropertyNames(Function.prototype),
  ...Object.getOwnPropertyNames(Array.prototype),
];
const NAMES = [...new Set([...inherited, ...inherited.map((name) => name.toLowerCase()), ...ANSWERED])];

test(`P21: a command is answered exactly when it is the bot's own, and an inherited name changes nothing (proved (exhaustive over ${NAMES.length} names: every own name of Object, Function and Array prototypes, as typed and lowercased, and the ${ANSWERED.size} real ones))`, () => {
  const dealt = step(NEW_SESSION, { kind: 'button', data: encodePress({ kind: 'play' }) }, testDeps(1));
  assert.ok(dealt.session.table !== null, 'the fixture deals a hand');
  const reach = { answered: 0, refused: 0 };
  for (const name of NAMES) {
    let result: ReturnType<typeof step> | undefined;
    assert.doesNotThrow(() => {
      result = step(dealt.session, { kind: 'command', name, args: '' }, testDeps(1));
    }, `/${name} threw`);
    assert.ok(result);
    const [only] = result.out;
    const unknown = result.out.length === 1 && only !== undefined && 'text' in only && only.text === UNKNOWN;
    assert.equal(!unknown, ANSWERED.has(name), `/${name}: ${JSON.stringify(result.out).slice(0, 120)}`);
    if (unknown) {
      assert.deepEqual(result.session, dealt.session, `/${name} changed the session`);
      reach.refused += 1;
    } else reach.answered += 1;
  }
  assert.equal(reach.answered, ANSWERED.size);
  assert.ok(reach.refused >= 60, `inherited names refused: ${reach.refused}, floor 60`);
});

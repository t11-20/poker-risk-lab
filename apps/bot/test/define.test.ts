import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { glossary } from '@prl/content';
import { type GlossaryEntry, glossaryParts } from '@prl/contracts';
import { entryText, lookup } from '../src/define.ts';
import { GONE } from '../src/quiz.ts';
import { NEW_SESSION, type StepResult, step } from '../src/step.ts';
import { CALLBACK_DATA_MAX_BYTES, decodePress } from '../src/view.ts';
import { buttonsOf, find, message, press, testDeps } from './helpers.ts';

const deps = testDeps(1);

function define(term: string): StepResult {
  return step(NEW_SESSION, { kind: 'command', name: 'define', args: term }, deps);
}

/** What the reader is shown of an entry's meaning: the short meaning, then what the definition adds. */
function meaning(entry: GlossaryEntry): string {
  const { lead, rest } = glossaryParts(entry);
  return [lead, rest].filter((part) => part !== null).join('\n\n');
}

function entries() {
  const all = glossary();
  assert.ok(all.length > 0, 'a sweep of nothing is not a pass');
  return all;
}

describe('/define', () => {
  test('an exact term answers with its definition, its formula and its see-also terms as buttons', () => {
    const shown = message(define('Pot odds'));
    const entry = entries().find((candidate) => candidate.id === 'pot-odds');
    assert.ok(entry?.formula !== undefined, 'pot-odds ships with a formula');
    assert.ok(shown.text.startsWith('Pot odds\n'));
    assert.ok(shown.text.includes(meaning(entry)));
    assert.ok(shown.text.includes(`Formula: ${entry.formula}`));
    assert.deepEqual(
      buttonsOf(define('Pot odds')).map((button) => decodePress(button.data)),
      (entry.seeAlso ?? []).map((id) => ({ kind: 'term', id })),
    );
  });

  test('case, punctuation, a leading "the" and the bracketed short name do not matter', () => {
    for (const [typed, id] of [
      ['POT ODDS', 'pot-odds'],
      ['  pot   odds ', 'pot-odds'],
      ['ev', 'expected-value'],
      ['Expected value', 'expected-value'],
      ['the nuts', 'nuts'],
      ['push fold', 'push-fold'],
      ['3-bet', 'three-bet'],
      ['spr', 'spr'],
    ] as const) {
      const found = lookup(typed);
      assert.equal(found.kind, 'found', `"${typed}" is found`);
      if (found.kind === 'found') assert.equal(found.entry.id, id, typed);
    }
    const dirty = lookup('dirty out');
    const dirtier = lookup('dirty outs');
    assert.ok(dirty.kind === 'found' && dirtier.kind === 'found');
    assert.equal(dirty.entry.id, dirtier.entry.id, 'one concept, one entry, whichever number is typed');
  });

  test('a merged entry still answers to its old id, by name and by a button sent before the merge', () => {
    let aliases = 0;
    for (const entry of entries()) {
      for (const alias of entry.aliases ?? []) {
        const found = lookup(alias.replace(/-/g, ' '));
        assert.ok(found.kind === 'found' && found.entry.id === entry.id, `"${alias}" finds ${entry.id}`);
        const pressed = step(NEW_SESSION, { kind: 'button', data: `g:${alias}` }, deps);
        assert.ok(message(pressed).text.includes(meaning(entry)), `the ${alias} button shows ${entry.id}`);
        aliases += 1;
      }
    }
    assert.ok(aliases >= 4, `only ${aliases} alias(es) read; a sweep of nothing is not a pass`);
  });

  test('every one of the 103 terms is reachable by its own name, and by a button', () => {
    const all = entries();
    assert.equal(all.length, 103, 'the shipped glossary has 103 entries');
    for (const entry of all) {
      const found = lookup(entry.term);
      assert.ok(found.kind === 'found' && found.entry.id === entry.id, `"${entry.term}" finds ${entry.id}`);
      const pressed = step(NEW_SESSION, { kind: 'button', data: `g:${entry.id}` }, deps);
      assert.ok(message(pressed).text.includes(meaning(entry)), `the ${entry.id} button shows it`);
    }
  });

  test('every term and see-also button fits in 64 bytes and opens an entry', () => {
    let measured = 0;
    for (const entry of entries()) {
      const shown = step(NEW_SESSION, { kind: 'button', data: `g:${entry.id}` }, deps);
      for (const button of buttonsOf(shown)) {
        measured += 1;
        assert.ok(Buffer.byteLength(button.data, 'utf8') <= CALLBACK_DATA_MAX_BYTES, button.data);
        const linked = press(shown.session, button, deps);
        assert.equal(message(linked).kind, 'send', `${entry.id} → ${button.label} opens an entry`);
      }
    }
    assert.ok(measured > 90, `${measured} see-also buttons measured`);
  });

  test('an unknown term is answered with the closest names, never a definition', () => {
    const near = define('blind');
    assert.match(
      message(near).text,
      /^There is no glossary entry called "blind"\. The closest names are below\.$/,
    );
    const labels = buttonsOf(near).map((button) => button.label);
    assert.ok(labels.includes('Blinds') && labels.includes('Big blind'), labels.join(', '));
    assert.equal(find(buttonsOf(define('pot ods')), /^Pot odds$/).label, 'Pot odds', 'a typo finds its term');

    const nothing = define('xyzzy');
    assert.match(
      message(nothing).text,
      /^There is no glossary entry called "xyzzy", and none with a name close to it\./,
    );
    assert.equal(buttonsOf(nothing).length, 0);
    for (const entry of entries()) {
      for (const shown of [message(near).text, message(nothing).text]) {
        assert.ok(
          !shown.includes(entry.short) && !shown.includes(entry.definition),
          `no definition of ${entry.id} is offered for an unknown term`,
        );
      }
    }
  });

  test('no entry repeats its first sentence after the short meaning, and the rest is shown', () => {
    let repeats = 0;
    for (const entry of entries()) {
      const text = entryText(entry).toLowerCase();
      const first = /^.+?[.!?](?:\s|$)/u.exec(entry.definition.trim())?.[0].trim() ?? '';
      const rest = entry.definition.trim().slice(first.length).trim().toLowerCase();
      if (rest !== '') assert.ok(text.includes(rest), `${entry.id} keeps the rest of its definition`);
      const short = entry.short.trim().replace(/\.$/u, '').toLowerCase();
      // Any opening clause, so a definition that goes on after a semicolon is held to it too.
      if (!entry.definition.trim().toLowerCase().startsWith(short)) continue;
      repeats += 1;
      assert.equal(text.split(short).length - 1, 1, `${entry.id} prints "${entry.short}" once`);
    }
    assert.ok(repeats > 0, 'no entry opened with its short meaning; a sweep of nothing is not a pass');
  });

  test('an entry without a short meaning shows its definition once, and a different short shows both', () => {
    const legacy = { id: 'old', term: 'Old', definition: 'The full old definition.', topics: [] };
    assert.equal(entryText(legacy as unknown as GlossaryEntry), 'Old\n\nThe full old definition.');
    const both = { ...legacy, short: 'a different plain meaning' } as GlossaryEntry;
    assert.equal(entryText(both), 'Old\n\na different plain meaning\n\nThe full old definition.');
    const same = { ...legacy, short: 'the full old definition' } as GlossaryEntry;
    assert.equal(entryText(same), 'Old\n\nthe full old definition');
  });

  test('a reader’s text is quoted back without anything a glossary name could not contain', () => {
    const shown = message(define(`<b>zzqq</b>${String.fromCodePoint(0x202e)}zz`));
    assert.match(shown.text, /^There is no glossary entry called "b zzqq b zz"/);
  });

  test('/define on its own, and the Glossary button, explain how, with starting terms to press', () => {
    const alone = message(define(''));
    assert.match(alone.text, /^Send \/define and a term/);
    const menu = step(NEW_SESSION, { kind: 'command', name: 'start', args: '' }, deps);
    const viaMenu = press(menu.session, find(buttonsOf(menu), /^Glossary$/), deps);
    assert.equal(message(viaMenu).text, alone.text);
    assert.equal(buttonsOf(viaMenu).length, 5, 'every starting term exists');
  });

  test('a term with nothing a glossary name could contain is answered as /define on its own', () => {
    for (const typed of ['☃☃☃', '?!', '—']) assert.deepEqual(define(typed), define(''), typed);
  });

  test('a term button for an entry that no longer exists is a toast', () => {
    const refused = step(NEW_SESSION, { kind: 'button', data: 'g:no-such-entry' }, deps);
    assert.deepEqual(refused.out, [{ kind: 'toast', text: GONE }]);
  });

  test('a lookup changes nothing about a hand in progress', () => {
    const menu = step(NEW_SESSION, { kind: 'command', name: 'start', args: '' }, deps);
    const hand = press(menu.session, find(buttonsOf(menu), /^Play a hand$/), deps);
    const looked = step(hand.session, { kind: 'command', name: 'define', args: 'outs' }, deps);
    assert.equal(looked.session, hand.session);
  });
});

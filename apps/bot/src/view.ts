/**
 * The table text, result text and buttons. Plain text with no `parse_mode`, because a MarkdownV2
 * message that misses one escape is refused with a 400.
 * `actionButtons` reads only `view.legalActions`. Bet and raise presets are clamped into the
 * engine's `[minTo, maxTo]`, so a refused size cannot be drawn.
 * Telegram caps `callback_data` at 64 bytes, and `encodePress` refuses anything longer.
 */

import { type GlossaryEntry, NOBODY_MATCHED, unmatchedPartOf } from '@prl/contracts';
import type { Action, HandResult, LegalAction, PlayerView, SeatIndex, SeatView } from '@prl/poker-engine';
import { rankIndexOf, suitIndexOf } from '@prl/poker-engine';
import { type CoachReading, coachLine, units } from './coach.ts';
import type { DecisionAction } from './learn.ts';
import { nameOf, READER_SEAT, type Table, who } from './table.ts';

export interface Button {
  readonly label: string;
  readonly data: string;
}

/** The wire form is `encodePress`/`decodePress`, and only that. */
export type Press =
  | { readonly kind: 'play' }
  | { readonly kind: 'about' }
  | { readonly kind: 'menu' }
  | { readonly kind: 'reset' }
  | { readonly kind: 'act'; readonly handId: string; readonly sequence: number; readonly action: Action }
  | { readonly kind: 'why'; readonly handId: string; readonly sequence: number }
  /** Asks for a typed bet or raise total. */
  | { readonly kind: 'size'; readonly handId: string; readonly sequence: number }
  | { readonly kind: 'next'; readonly handId: string }
  | { readonly kind: 'quizzes' }
  | { readonly kind: 'topic'; readonly topic: string }
  | { readonly kind: 'quiz'; readonly quizId: string }
  | { readonly kind: 'choose'; readonly at: QuizMoment; readonly option: number }
  | { readonly kind: 'decide'; readonly at: QuizMoment; readonly action: DecisionAction }
  /** Shows a numeric question's computed figure without an answer. */
  | { readonly kind: 'reveal'; readonly at: QuizMoment }
  | { readonly kind: 'onward'; readonly at: QuizMoment }
  | { readonly kind: 'lessons'; readonly page: number }
  /** Opens a lesson as a new message. */
  | { readonly kind: 'lesson'; readonly lessonId: string }
  /** Edits the same message. Numbered from 0. The last page is the key takeaways. */
  | { readonly kind: 'lessonPage'; readonly lessonId: string; readonly page: number }
  | { readonly kind: 'glossary' }
  | { readonly kind: 'term'; readonly id: string };

/** A run is a fresh tag from `Deps.newTag`, so a button from an earlier run matches nothing. */
export interface QuizMoment {
  readonly run: string;
  readonly position: number;
}

export const CALLBACK_DATA_MAX_BYTES = 64;

export function termButton(entry: GlossaryEntry): Button {
  return { label: entry.term, data: encodePress({ kind: 'term', id: entry.id }) };
}

/** Two to a row. A phone fits about two thirty-character terms across. */
export function inPairs(buttons: readonly Button[]): Button[][] {
  const rows: Button[][] = [];
  for (let index = 0; index < buttons.length; index += 2) rows.push(buttons.slice(index, index + 2));
  return rows;
}

export function encodePress(press: Press): string {
  const data = wireOf(press);
  const bytes = Buffer.byteLength(data, 'utf8');
  if (bytes > CALLBACK_DATA_MAX_BYTES) {
    throw new Error(`callback data "${data}" is ${bytes} bytes; Telegram allows ${CALLBACK_DATA_MAX_BYTES}`);
  }
  return data;
}

function wireOf(press: Press): string {
  switch (press.kind) {
    case 'play':
      return 'p';
    case 'about':
      return 'i';
    case 'menu':
      return 'm';
    case 'reset':
      return 'z';
    case 'act':
      return `a:${press.handId}:${press.sequence}:${actionCode(press.action)}`;
    case 'why':
      return `w:${press.handId}:${press.sequence}`;
    case 'size':
      return `s:${press.handId}:${press.sequence}`;
    case 'next':
      return `n:${press.handId}`;
    case 'quizzes':
      return 'q';
    // Presses that start something carry content ids, because they have no run tag and an index
    // would name different content after a reorder. In-run presses use positions. The longest id
    // ships at 33 bytes.
    case 'topic':
      return `qt:${press.topic}`;
    case 'quiz':
      return `qs:${press.quizId}`;
    case 'choose':
      return `qa:${momentCode(press.at)}:${press.option}`;
    case 'decide':
      return `qd:${momentCode(press.at)}:${press.action === 'fold' ? 'f' : 'c'}`;
    case 'reveal':
      return `qr:${momentCode(press.at)}`;
    case 'onward':
      return `qn:${momentCode(press.at)}`;
    case 'lessons':
      return `ll:${press.page}`;
    case 'lesson':
      return `lo:${press.lessonId}`;
    case 'lessonPage':
      return `lp:${press.lessonId}:${press.page}`;
    case 'glossary':
      return 'd';
    case 'term':
      return `g:${press.id}`;
  }
}

function momentCode(at: QuizMoment): string {
  return `${at.run}:${at.position}`;
}

function actionCode(action: Action): string {
  switch (action.type) {
    case 'fold':
      return 'f';
    case 'check':
      return 'k';
    case 'call':
      return 'c';
    case 'bet':
      return `b${action.to}`;
    case 'raise':
      return `r${action.to}`;
  }
}

const HAND_ID = '[A-Za-z0-9_-]{1,24}-\\d{1,6}';
const MOMENT = '([A-Za-z0-9_-]{1,24}):(\\d{1,3})';
const PATTERNS = {
  act: new RegExp(`^a:(${HAND_ID}):(\\d{1,6}):(f|k|c|b\\d{1,9}|r\\d{1,9})$`),
  whyOrSize: new RegExp(`^([ws]):(${HAND_ID}):(\\d{1,6})$`),
  next: new RegExp(`^n:(${HAND_ID})$`),
  topic: /^qt:([a-z0-9-]{1,60})$/,
  quiz: /^qs:([a-z0-9-]{1,60})$/,
  choose: new RegExp(`^qa:${MOMENT}:(\\d)$`),
  decide: new RegExp(`^qd:${MOMENT}:(f|c)$`),
  reveal: new RegExp(`^qr:${MOMENT}$`),
  onward: new RegExp(`^qn:${MOMENT}$`),
  term: /^g:([a-z0-9-]{1,60})$/,
  lessons: /^ll:(\d{1,2})$/,
  // 57 is the longest id whose `lp:<id>:<two digits>` fits in 64 bytes.
  lesson: /^lo:([a-z0-9-]{1,57})$/,
  lessonPage: /^lp:([a-z0-9-]{1,57}):(\d{1,2})$/,
};

function momentOf(match: RegExpExecArray): QuizMoment {
  return { run: match[1] ?? '', position: Number(match[2]) };
}

/** Untrusted input, since a client can send any string. Null for anything this process did not write. */
export function decodePress(data: string): Press | null {
  if (data === 'p') return { kind: 'play' };
  if (data === 'i') return { kind: 'about' };
  if (data === 'm') return { kind: 'menu' };
  if (data === 'z') return { kind: 'reset' };
  const act = PATTERNS.act.exec(data);
  if (act !== null) {
    const [, handId = '', sequence = '', code = ''] = act;
    return { kind: 'act', handId, sequence: Number(sequence), action: actionOfCode(code) };
  }
  const decision = PATTERNS.whyOrSize.exec(data);
  if (decision !== null) {
    const [, code, handId = '', sequence = ''] = decision;
    return { kind: code === 'w' ? 'why' : 'size', handId, sequence: Number(sequence) };
  }
  const next = PATTERNS.next.exec(data);
  if (next !== null) return { kind: 'next', handId: next[1] ?? '' };
  if (data === 'q') return { kind: 'quizzes' };
  if (data === 'd') return { kind: 'glossary' };
  const topic = PATTERNS.topic.exec(data);
  if (topic !== null) return { kind: 'topic', topic: topic[1] ?? '' };
  const quiz = PATTERNS.quiz.exec(data);
  if (quiz !== null) return { kind: 'quiz', quizId: quiz[1] ?? '' };
  const choose = PATTERNS.choose.exec(data);
  if (choose !== null) return { kind: 'choose', at: momentOf(choose), option: Number(choose[3]) };
  const decide = PATTERNS.decide.exec(data);
  if (decide !== null)
    return { kind: 'decide', at: momentOf(decide), action: decide[3] === 'f' ? 'fold' : 'call' };
  const reveal = PATTERNS.reveal.exec(data);
  if (reveal !== null) return { kind: 'reveal', at: momentOf(reveal) };
  const onward = PATTERNS.onward.exec(data);
  if (onward !== null) return { kind: 'onward', at: momentOf(onward) };
  const term = PATTERNS.term.exec(data);
  if (term !== null) return { kind: 'term', id: term[1] ?? '' };
  return decodeLessonPress(data);
}

function decodeLessonPress(data: string): Press | null {
  const lessons = PATTERNS.lessons.exec(data);
  if (lessons !== null) return { kind: 'lessons', page: Number(lessons[1]) };
  const lesson = PATTERNS.lesson.exec(data);
  if (lesson !== null) return { kind: 'lesson', lessonId: lesson[1] ?? '' };
  const page = PATTERNS.lessonPage.exec(data);
  if (page !== null) return { kind: 'lessonPage', lessonId: page[1] ?? '', page: Number(page[2]) };
  return null;
}

function actionOfCode(code: string): Action {
  if (code === 'f') return { type: 'fold' };
  if (code === 'k') return { type: 'check' };
  if (code === 'c') return { type: 'call' };
  const to = Number(code.slice(1));
  return code.startsWith('b') ? { type: 'bet', to } : { type: 'raise', to };
}

/** Fractions of the pot after a call, as street totals. Then the engine's minimum and all-in. */
const SIZE_PRESETS: readonly { readonly label: string; readonly potFraction: number }[] = [
  { label: '½ pot', potFraction: 0.5 },
  { label: 'Pot', potFraction: 1 },
];

export function actionButtons(view: PlayerView): Button[][] {
  const own = view.seats.find((seat) => seat.isSelf);
  if (own === undefined) return [];
  const at = (action: Action, label: string): Button => ({
    label,
    data: encodePress({ kind: 'act', handId: view.handId, sequence: view.actionSequence, action }),
  });
  const passive: Button[] = [];
  const sizes: Button[] = [];
  for (const legal of view.legalActions) {
    if (legal.type === 'fold') passive.push(at({ type: 'fold' }, 'Fold'));
    if (legal.type === 'check') passive.push(at({ type: 'check' }, 'Check'));
    if (legal.type === 'call') {
      // The recap says "You call, all in" afterwards, so the button says it before.
      const tail = legal.allInAtMax ? ', all in' : '';
      passive.push(at({ type: 'call' }, `Call ${view.amountToCall.toLocaleString('en-US')}${tail}`));
    }
    if (legal.type === 'bet' || legal.type === 'raise') {
      for (const size of sizesFor(legal, view, own))
        sizes.push(at({ type: legal.type, to: size.to }, size.label));
      if ((legal.minTo ?? 0) < (legal.maxTo ?? 0)) {
        const press = { kind: 'size', handId: view.handId, sequence: view.actionSequence } as const;
        sizes.push({ label: 'Other size…', data: encodePress(press) });
      }
    }
  }
  return sizes.length === 0 ? [passive] : [passive, ...inPairs(sizes)];
}

/**
 * Preset totals `committed + toCall + f × (pot + toCall)`, clamped and deduplicated. A street total,
 * because the engine's `to` is one.
 */
function sizesFor(legal: LegalAction, view: PlayerView, own: SeatView): { to: number; label: string }[] {
  const minTo = legal.minTo;
  const maxTo = legal.maxTo;
  if (minTo === undefined || maxTo === undefined) return [];
  const verb = legal.type === 'bet' ? 'Bet' : 'Raise to';
  const afterCall = own.committedThisStreet + view.amountToCall;
  const candidates = [
    { to: minTo, label: legal.type === 'bet' ? 'Bet' : 'Min raise to' },
    ...SIZE_PRESETS.map((preset) => ({
      to: Math.round(afterCall + preset.potFraction * (view.potTotal + view.amountToCall)),
      label: `${preset.label}: ${verb.toLowerCase()}`,
    })),
  ];
  const seen = new Set<number>();
  const sizes: { to: number; label: string }[] = [];
  for (const candidate of candidates) {
    const to = Math.min(maxTo, Math.max(minTo, candidate.to));
    if (to === maxTo || seen.has(to)) continue;
    seen.add(to);
    sizes.push({ to, label: `${candidate.label} ${to.toLocaleString('en-US')}` });
  }
  if (!seen.has(maxTo)) sizes.push({ to: maxTo, label: `All-in ${maxTo.toLocaleString('en-US')}` });
  return sizes.sort((left, right) => left.to - right.to);
}

const SUIT_SYMBOLS = ['♣', '♦', '♥', '♠'] as const;
const RANK_TEXT = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'] as const;

/** `A♥`, `10♠`. The suit is a symbol and never a colour alone (guardrail §6). */
export function cardText(card: number): string {
  return `${RANK_TEXT[rankIndexOf(card)] ?? '?'}${SUIT_SYMBOLS[suitIndexOf(card)] ?? '?'}`;
}

export function cardsText(cards: readonly number[]): string {
  return cards.map(cardText).join(' ');
}

const STREET_WORDS: Readonly<Record<PlayerView['street'], string>> = {
  preflop: 'Preflop',
  flop: 'Flop',
  turn: 'Turn',
  river: 'River',
  showdown: 'Showdown',
  complete: 'Hand over',
};

function seatLine(table: Table, view: PlayerView, seat: SeatView): string {
  const parts = [seat.position ?? '-', nameOf(table, seat.seat), units(seat.stack)];
  if (seat.committedThisStreet > 0)
    parts.push(`in front ${seat.committedThisStreet.toLocaleString('en-US')}`);
  if (seat.status === 'folded') parts.push('folded');
  // A settled seat's stack is paid out, so "all-in" beside it would contradict the number.
  if (view.street === 'complete') return parts.join(' · ');
  if (seat.status === 'allIn') parts.push('all-in');
  if (seat.isToAct) parts.push('to act');
  return parts.join(' · ');
}

/**
 * The sequence of each all-in. The log carries no flag, but an all-in seat never acts again, so its
 * last action that paid anything is the one that emptied its stack.
 */
function allInSequences(view: PlayerView): Set<number> {
  const sequences = new Set<number>();
  for (const seat of view.seats) {
    if (seat.status !== 'allIn') continue;
    const last = view.actions.findLast((logged) => logged.seat === seat.seat && logged.amountPaid > 0);
    if (last !== undefined) sequences.add(last.sequence);
  }
  return sequences;
}

export function actionWords(
  table: Table,
  view: PlayerView,
  seat: SeatIndex,
  action: Action,
  allIn: boolean,
): string {
  const name = who(table, view, seat);
  const tail = allIn ? ', all in' : '';
  const verb = (third: string, second: string): string =>
    `${name} ${seat === READER_SEAT ? second : third}${tail}`;
  switch (action.type) {
    case 'fold':
      return verb('folds', 'fold');
    case 'check':
      return verb('checks', 'check');
    case 'call':
      return verb('calls', 'call');
    case 'bet':
      return verb(`bets ${action.to.toLocaleString('en-US')}`, `bet ${action.to.toLocaleString('en-US')}`);
    case 'raise':
      return verb(
        `raises to ${action.to.toLocaleString('en-US')}`,
        `raise to ${action.to.toLocaleString('en-US')}`,
      );
  }
}

/** What happened since the reader last decided, so the bots' moves are legible in one message. */
function recap(table: Table, view: PlayerView): string[] {
  let from = -1;
  for (let index = view.actions.length - 1; index >= 0; index -= 1) {
    if (view.actions[index]?.seat === READER_SEAT) {
      from = index + 1;
      break;
    }
  }
  const since = view.actions.slice(Math.max(0, from));
  if (since.length === 0) return [];
  // One line per street, so actions on different streets do not read as one.
  const lines: string[] = [];
  const allIn = allInSequences(view);
  for (const [index, logged] of since.entries()) {
    const words = actionWords(table, view, logged.seat, logged.action, allIn.has(logged.sequence));
    if (since[index - 1]?.street === logged.street) lines[lines.length - 1] += `, ${words}`;
    else lines.push(`${STREET_WORDS[logged.street]}: ${words}`);
  }
  return ['', `${from === -1 ? 'So far' : 'Since your last move'}:`, ...lines.map((line) => `${line}.`)];
}

function unmatchedOf(result: HandResult, award: HandResult['awards'][number]): number {
  const pot = result.pots.find((entry) => entry.index === award.potIndex);
  return pot === undefined ? 0 : Math.min(award.amount, unmatchedPartOf(pot, result.pots));
}

/** Once settled, the pot is what was contested: chips that went back unmatched were never in it. */
function potShown(view: PlayerView): number {
  const result = view.result;
  if (result === null) return view.potTotal;
  return result.pots.reduce((sum, pot) => sum + pot.amount - unmatchedPartOf(pot, result.pots), 0);
}

function header(table: Table, view: PlayerView): string[] {
  const own = view.seats.find((seat) => seat.isSelf);
  return [
    `Hand ${view.handNumber} · ${STREET_WORDS[view.street]} · Pot ${units(potShown(view))}`,
    `Board: ${view.board.length === 0 ? '(none yet)' : cardsText(view.board)}`,
    `Your cards: ${own?.holeCards == null ? '(none)' : cardsText(own.holeCards)}`,
    '',
    ...view.seats.map((seat) => seatLine(table, view, seat)),
  ];
}

export function tableText(table: Table, view: PlayerView, coach: CoachReading | null): string {
  const lines = header(table, view);
  lines.push(...recap(table, view));
  lines.push('');
  if (view.amountToCall > 0) {
    lines.push(
      `Your turn: ${view.amountToCall.toLocaleString('en-US')} to call into ${units(view.potTotal)}.`,
    );
  } else {
    lines.push('Your turn: nothing to call.');
  }
  if (coach !== null) lines.push('', coachLine(coach));
  return lines.join('\n');
}

/**
 * As the API narrates it: "the main pot" implies a side pot, and a part that only goes back unmatched is
 * not one, so it is left out of `potCount`.
 */
function potName(potIndex: number, potCount: number): string {
  if (potCount <= 1) return 'the pot';
  return potIndex === 0 ? 'the main pot' : `side pot ${potIndex}`;
}

/** The table once the hand is over: who won what, and the cards that were actually shown. */
export function resultText(table: Table, view: PlayerView): string {
  const lines = header(table, view);
  lines.push(...recap(table, view));
  const result = view.result;
  if (result === null) return lines.join('\n');
  lines.push('');
  if (result.showdowns.length > 0) {
    lines.push('Shown at showdown:');
    for (const shown of result.showdowns) {
      lines.push(`${who(table, view, shown.seat)}: ${cardsText(shown.holeCards)}, ${shown.description}`);
    }
  } else {
    lines.push('Nobody showed: everyone else folded.');
  }
  const potCount = result.pots.filter((pot) => pot.amount > unmatchedPartOf(pot, result.pots)).length;
  for (const award of result.awards) {
    const name = who(table, view, award.seat);
    const reader = award.seat === READER_SEAT;
    const back = unmatchedOf(result, award);
    if (back > 0) lines.push(`${name} ${reader ? 'get' : 'gets'} back ${units(back)} ${NOBODY_MATCHED}.`);
    if (award.amount === back) continue;
    const pot = potName(award.potIndex, potCount);
    const split = award.wasSplit ? ' (split)' : '';
    lines.push(`${name} ${reader ? 'win' : 'wins'} ${units(award.amount - back)} from ${pot}${split}.`);
  }
  const net = result.netBySeat[READER_SEAT] ?? 0;
  const stack = view.seats.find((seat) => seat.isSelf)?.stack ?? 0;
  const signed = net > 0 ? `+${net.toLocaleString('en-US')}` : net.toLocaleString('en-US');
  lines.push(`Your result this hand: ${signed} units. You have ${units(stack)}.`);
  return lines.join('\n');
}

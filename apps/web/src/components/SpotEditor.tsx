'use client';

/**
 * The Lab's spot editor: cards from a picker, the stacks and bets as fields, and the analysis worked
 * out again on every valid change. Saves go to this browser only (`spot-storage.ts`), and nothing here
 * calls the API, so an edited spot can never be recorded against a built-in scenario's id.
 */

import { Button, Callout, CardPicker, CoachPanel, Panel, useFocusRescue } from '@prl/ui';
import { nextOpenSlot, pickCard, pickMessage, removeCard } from '@prl/ui/card-picker';
import { formatChips } from '@prl/ui/format';
import { useSearchParams } from 'next/navigation';
import {
  type ReactElement,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import {
  blankDraft,
  cardName,
  foldRateHint,
  type HandKind,
  MAX_OPPONENTS,
  type OpponentDraft,
  type SavedSpot,
  type SpotDraft,
} from '../lib/spot.ts';
import {
  addOpponent,
  allSlots,
  caretAfterRemove,
  clearBoard,
  errorsToShow,
  focusSlotFor,
  handSeatFor,
  pickerGroups,
  priceLine,
  randomHand,
  refusedSentence,
  removeOpponent,
  updateOpponent,
  withSlotCard,
} from '../lib/spot-editing.ts';
import { editorTarget, savedFor, spotAddress } from '../lib/spot-editor-url.ts';
import { CHECK_MARKED_FIELDS, statusText } from '../lib/spot-glance.ts';
import { askingOn, type Removal, type Said, stillTrue } from '../lib/spot-prompt.ts';
import {
  duplicateDraft,
  type HeldCopy,
  keepMine,
  newSpotId,
  noticeSentence,
  refusalSentence,
  repeated,
  type StorageNotice,
  type StoredSync,
  saveRefusal,
  saveSpot,
  storedCopy,
  syncWithStored,
  type WriteResult,
} from '../lib/spot-storage.ts';
import {
  type FieldErrors,
  type FieldKey,
  type OpponentField,
  opponentField,
  validateDraft,
} from '../lib/spot-validate.ts';
import { useSpotLibrary } from '../lib/use-spot-library.ts';
import { moveCaret, useSpotPrompt } from '../lib/use-spot-prompt.ts';
import { type ReportState, useSpotReport } from '../lib/use-spot-report.ts';
import { NUMBERS_ID, NumbersGlance } from './NumbersGlance.tsx';

export interface BuiltInOriginal {
  readonly title: string;
  readonly draft: SpotDraft;
  /** The scenario leaves raising out, and a copy of it does not. */
  readonly setsRaiseAside?: boolean;
}

export interface SpotEditorProps {
  /** Every built-in, so an edit can be reset to its original without asking the server. */
  readonly originals: Readonly<Record<string, BuiltInOriginal>>;
}

interface Editing {
  readonly id: string | null;
  readonly from: string | null;
}

const HAND_KINDS: readonly { readonly kind: HandKind; readonly label: string }[] = [
  { kind: 'range', label: 'Range' },
  { kind: 'cards', label: 'Exact cards' },
  { kind: 'none', label: 'Not modelled' },
];

const SAVE_CONFIRMATION = 'Saved in this browser.';

/** A repeated sentence carries a trailing no-break space, so the live region announces it again. */
export const saveSucceeded = (status: string): boolean => status.trimEnd() === SAVE_CONFIRMATION;

function draftsMatch(a: SpotDraft | null, b: SpotDraft): boolean {
  return a !== null && JSON.stringify(a) === JSON.stringify(b);
}

/** One labelled text field with its hint and error, wired through `aria-describedby`. */
/** `field` marks the input, so Save can focus the first one at fault before its error is drawn. */
function TextField(props: {
  readonly label: string;
  readonly field: FieldKey;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly error: string | undefined;
  readonly hint?: string;
  /** A hint printed once for several fields, such as every opponent's Stack. */
  readonly describedBy?: string;
  readonly numeric?: boolean;
  readonly suffix?: string;
  readonly disabled?: boolean;
  readonly wide?: boolean;
}): ReactElement {
  const {
    label,
    field,
    value,
    onChange,
    error,
    hint,
    describedBy,
    numeric = false,
    suffix,
    disabled = false,
    wide = false,
  } = props;
  const id = useId();
  const described = [
    hint === undefined ? null : `${id}-hint`,
    describedBy ?? null,
    error === undefined ? null : `${id}-error`,
  ]
    .filter((part) => part !== null)
    .join(' ');
  return (
    <div className={wide ? 'prl-field prl-spot-field--wide' : 'prl-field'}>
      <label className="prl-field__label" htmlFor={id}>
        {label}
      </label>
      <span className="prl-spot-field__control">
        <input
          id={id}
          className={numeric ? 'prl-input prl-number' : 'prl-input'}
          type="text"
          inputMode={numeric ? 'numeric' : 'text'}
          autoComplete="off"
          spellCheck={!numeric}
          data-field={field}
          disabled={disabled}
          value={value}
          aria-invalid={error === undefined ? undefined : true}
          {...(described === '' ? {} : { 'aria-describedby': described })}
          onChange={(event) => onChange(event.target.value)}
        />
        {suffix === undefined ? null : (
          <span className="prl-spot-field__suffix" aria-hidden="true">
            {suffix}
          </span>
        )}
      </span>
      {hint === undefined ? null : (
        <p className="prl-field__hint" id={`${id}-hint`}>
          {hint}
        </p>
      )}
      {error === undefined ? null : (
        <p className="prl-field__error" id={`${id}-error`}>
          {error}
        </p>
      )}
    </div>
  );
}

function ErrorLine({
  id,
  message,
}: {
  readonly id: string;
  readonly message: string | undefined;
}): ReactElement | null {
  if (message === undefined) return null;
  return (
    <p className="prl-field__error" id={id}>
      {message}
    </p>
  );
}

/** `waiting` names what is still missing while no field is marked, so an untouched spot says what to do. */
export function AnalysisBody({
  state,
  waiting,
}: {
  readonly state: ReportState;
  readonly waiting: string | null;
}): ReactNode {
  if (state.kind === 'refused') return <p className="prl-field__error">{state.message}</p>;
  const report = state.kind === 'ready' ? state.report : state.previous;
  if (report === null) {
    return (
      <p className="prl-note">
        {state.kind === 'idle' ? (waiting ?? CHECK_MARKED_FIELDS) : 'Working out the numbers.'}
      </p>
    );
  }
  return (
    <>
      {state.kind === 'idle' ? (
        <Callout tone="note" title="Out of date">
          These numbers are for the last complete spot, not this one. {waiting ?? CHECK_MARKED_FIELDS}
        </Callout>
      ) : null}
      <CoachPanel report={report} title="The analysis" unnestOnPhone />
    </>
  );
}

function seatLegend(opponent: OpponentDraft, index: number): string {
  return opponent.name.trim() === '' ? `Opponent ${index + 1}` : opponent.name.trim();
}

/** The ids of the opponent help printed once above every seat, which each seat's fields point at. */
interface OpponentHelpIds {
  readonly stack: string;
  readonly bet: string;
  readonly notModelled: string;
}

/** Once for every seat: five opponents repeated it five times, about 470px a seat at 1440. */
function OpponentHelp({ ids }: { readonly ids: OpponentHelpIds }): ReactElement {
  return (
    <div className="prl-spot-editor__opponent-help">
      <p className="prl-field__hint">
        <strong>Stack</strong> <span id={ids.stack}>What they had when this street's betting began.</span>
      </p>
      <p className="prl-field__hint">
        <strong>Bet</strong>{' '}
        <span id={ids.bet}>Their chips in on this street. The largest bet is the one you face.</span>
      </p>
      <p className="prl-field__hint">
        <strong>Not modelled</strong>{' '}
        <span id={ids.notModelled}>
          Still in the hand, but the analysis does not model their cards: it compares your hand with the
          opponents that have a range or cards.
        </span>
      </p>
    </div>
  );
}

function OpponentFields(props: {
  readonly opponent: OpponentDraft;
  readonly index: number;
  readonly removable: boolean;
  readonly errors: FieldErrors;
  /** The table-level error's id while it is shown: the hand choices are what a reader changes to fix it. */
  readonly tableErrorId: string | undefined;
  readonly help: OpponentHelpIds;
  readonly onChange: (change: Partial<Omit<OpponentDraft, 'key'>>, field: OpponentField | null) => void;
  readonly onRemove: () => void;
}): ReactElement {
  const { opponent, index, removable, errors, tableErrorId, help, onChange, onRemove } = props;
  const key = (field: OpponentField): FieldKey => opponentField(opponent.key, field);
  const legend = seatLegend(opponent, index);
  const err = (field: Parameters<typeof opponentField>[1]): string | undefined =>
    errors.get(opponentField(opponent.key, field));
  return (
    <fieldset className="prl-spot-editor__opponent">
      <legend className="prl-spot-editor__legend">{legend}</legend>
      <div className="prl-spot-editor__fields">
        <TextField
          label="Name"
          wide
          field={key('name')}
          value={opponent.name}
          onChange={(name) => onChange({ name }, 'name')}
          error={err('name')}
        />
        <TextField
          label="Stack"
          field={key('stack')}
          describedBy={help.stack}
          numeric
          value={opponent.stack}
          onChange={(stack) => onChange({ stack }, 'stack')}
          error={err('stack')}
        />
        <TextField
          label="Bet"
          field={key('bet')}
          describedBy={help.bet}
          numeric
          value={opponent.bet}
          onChange={(bet) => onChange({ bet }, 'bet')}
          error={err('bet')}
        />
      </div>
      <fieldset className="prl-spot-editor__kinds">
        <legend className="prl-field__label">Their hand</legend>
        {HAND_KINDS.map((choice) => (
          <label className="prl-spot-editor__kind" key={choice.kind}>
            <input
              className="prl-choice__control"
              type="radio"
              name={`hand-${opponent.key}`}
              value={choice.kind}
              checked={opponent.handKind === choice.kind}
              aria-describedby={
                [choice.kind === 'none' ? help.notModelled : null, tableErrorId ?? null]
                  .filter((part) => part !== null)
                  .join(' ') || undefined
              }
              onChange={() => onChange({ handKind: choice.kind }, null)}
            />
            {choice.label}
          </label>
        ))}
      </fieldset>
      <HandField
        opponent={opponent}
        legend={legend}
        field={key('range')}
        error={err('range')}
        onChange={(change) => onChange(change, 'range')}
      />
      {removable ? (
        <Button
          size="sm"
          variant="ghost"
          onClick={onRemove}
          aria-label={`Remove ${legend}`}
          data-remove={opponent.key}
        >
          Remove
        </Button>
      ) : null}
    </fieldset>
  );
}

function HandField(props: {
  readonly opponent: OpponentDraft;
  readonly legend: string;
  readonly field: FieldKey;
  readonly error: string | undefined;
  readonly onChange: (change: Partial<Omit<OpponentDraft, 'key'>>) => void;
}): ReactElement | null {
  const { opponent, legend, field, error, onChange } = props;
  if (opponent.handKind === 'range') {
    return (
      <TextField
        label="Range"
        field={field}
        hint="Hands like QQ+, AKs, KQo, 22-66 or A2s+, with commas between, or top:20 for the strongest 20%."
        value={opponent.range}
        onChange={(range) => onChange({ range })}
        error={error}
      />
    );
  }
  if (opponent.handKind === 'cards') {
    return <p className="prl-note">Pick their two cards in the Cards panel, under {legend}&rsquo;s hand.</p>;
  }
  return null;
}

interface BarRefs {
  readonly keep: RefObject<HTMLButtonElement | null>;
  readonly save: RefObject<HTMLButtonElement | null>;
  readonly removal: RefObject<HTMLButtonElement | null>;
}

export function EditorBar(props: {
  readonly confirming: Removal | null;
  readonly ready: boolean;
  readonly ownEdit: boolean;
  readonly saved: boolean;
  readonly dirty: boolean;
  readonly status: string;
  readonly refs: BarRefs;
  readonly onSave: () => void;
  readonly onDuplicate: () => void;
  readonly onAsk: (write: Removal) => void;
  readonly onCancel: () => void;
  readonly onConfirmed: () => void;
}): ReactElement {
  const { confirming, ready, ownEdit, saved, dirty, status, refs } = props;
  const { onSave, onDuplicate, onAsk, onCancel, onConfirmed } = props;
  if (confirming !== null) {
    const deleting = confirming === 'delete';
    return (
      // Keyed apart, so "Keep it" unmounts rather than becoming the button drawn in its place.
      <div className="prl-spot-editor__bar" key="ask">
        <p>
          {deleting
            ? 'Delete this spot from this browser? This cannot be undone.'
            : 'Remove your edit and go back to the original?'}
        </p>
        <Button ref={refs.keep} onClick={onCancel}>
          Keep it
        </Button>
        <Button onClick={onConfirmed}>{deleting ? 'Delete' : 'Reset to original'}</Button>
      </div>
    );
  }
  return (
    <div className="prl-spot-editor__bar" key="actions">
      <Button variant="primary" ref={refs.save} onClick={onSave} aria-disabled={!ready}>
        Save
      </Button>
      <Button onClick={onDuplicate}>Duplicate</Button>
      {ownEdit ? (
        <Button ref={refs.removal} onClick={() => onAsk('reset')}>
          Reset to original
        </Button>
      ) : null}
      {!ownEdit && saved ? (
        <Button ref={refs.removal} onClick={() => onAsk('delete')}>
          Delete
        </Button>
      ) : null}
      <p className="prl-spot-editor__state" data-save-confirmation={SAVE_CONFIRMATION}>
        <span>{dirty ? 'Not saved yet' : saveSucceeded(status) ? SAVE_CONFIRMATION : 'Saved'}</span>
      </p>
    </div>
  );
}

function ResultSection({
  state,
  waiting,
}: {
  readonly state: ReportState;
  readonly waiting: string | null;
}): ReactElement {
  const titleId = useId();
  return (
    <section
      className="prl-spot-editor__result"
      id={NUMBERS_ID}
      aria-labelledby={titleId}
      aria-busy={state.kind === 'working'}
      data-tour="result"
      data-state={state.kind}
      data-ms={state.kind === 'ready' ? Math.round(state.ms) : undefined}
    >
      <div className="prl-spot-editor__result-head">
        <h2 className="prl-spot-editor__result-title" id={titleId}>
          Numbers
        </h2>
        <p className="prl-spot-editor__status" data-tour="run" data-state={state.kind}>
          {statusText(state)}
          {state.kind === 'idle' ? null : (
            <span className="prl-spot-editor__status-note">
              {' '}
              &middot; Every change works the numbers out again, here in your browser.
            </span>
          )}
        </p>
      </div>
      <AnalysisBody state={state} waiting={waiting} />
    </section>
  );
}

type Change = (next: SpotDraft, field?: FieldKey | null) => void;

function EditorNotes(props: {
  readonly notice: StorageNotice | null;
  readonly unknownFrom: boolean;
  readonly orphan: boolean;
  readonly linked: string | null;
  readonly ownEdit: boolean;
  readonly setsRaiseAside: boolean;
}): ReactElement {
  const { notice, unknownFrom, orphan, linked, ownEdit, setsRaiseAside } = props;
  return (
    <>
      {notice === null ? null : <p className="prl-note prl-spot-editor__notice">{noticeSentence(notice)}</p>}
      {unknownFrom ? (
        <p className="prl-note">That scenario is not one this page knows, so this is a blank spot instead.</p>
      ) : null}
      {orphan ? (
        <p className="prl-note">
          This was an edit of a scenario this page no longer has, so it is kept as your own spot.
        </p>
      ) : null}
      {linked === null ? null : (
        <p className="prl-note">
          {ownEdit
            ? `Your edit of "${linked}". The original scenario is unchanged.`
            : `A copy of "${linked}". Saving keeps your copy in this browser; the original stays as it is.`}
          {setsRaiseAside
            ? ' The scenario leaves raising out. This page counts a raise wherever one is possible.'
            : null}
        </p>
      )}
    </>
  );
}

function PotPanel(props: {
  readonly draft: SpotDraft;
  readonly err: (key: FieldKey) => string | undefined;
  readonly change: Change;
}): ReactElement {
  const { draft, err, change } = props;
  const price = priceLine(draft);
  return (
    <Panel title="Pot and you" headingLevel={2}>
      <div className="prl-spot-editor__fields">
        <TextField
          label="Name"
          wide
          field="name"
          value={draft.name}
          onChange={(name) => change({ ...draft, name }, 'name')}
          error={err('name')}
        />
        <TextField
          label="Pot before bets"
          field="potBefore"
          hint="Chips in the middle before this street's betting, including any a folded player put in."
          numeric
          value={draft.potBefore}
          onChange={(potBefore) => change({ ...draft, potBefore }, 'potBefore')}
          error={err('potBefore')}
        />
        <TextField
          label="Big blind"
          field="bigBlind"
          numeric
          value={draft.bigBlind}
          onChange={(bigBlind) => change({ ...draft, bigBlind }, 'bigBlind')}
          error={err('bigBlind')}
        />
        <TextField
          label="Your stack"
          field="heroStack"
          hint="What you had when this street's betting began."
          numeric
          value={draft.heroStack}
          onChange={(heroStack) => change({ ...draft, heroStack }, 'heroStack')}
          error={err('heroStack')}
        />
        <TextField
          label="You put in"
          field="heroBet"
          hint="Chips you have already put in on this street, such as a blind."
          numeric
          value={draft.heroBet}
          onChange={(heroBet) => change({ ...draft, heroBet }, 'heroBet')}
          error={err('heroBet')}
        />
      </div>
      <p className="prl-spot-editor__price" aria-live="off">
        {price === null
          ? 'The pot and the price show once the amounts are whole numbers.'
          : `Pot now ${formatChips(price.pot)}. To call ${formatChips(price.toCall)}${
              price.allIn ? ', which puts you all in' : ''
            }.`}
      </p>
    </Panel>
  );
}

function AssumptionsPanel(props: {
  readonly draft: SpotDraft;
  readonly error: string | undefined;
  readonly change: Change;
}): ReactElement {
  const { draft, error, change } = props;
  return (
    <Panel title="Assumptions" headingLevel={2}>
      <label className="prl-spot-editor__check">
        <input
          className="prl-choice__control"
          type="checkbox"
          checked={draft.neverFolds}
          onChange={(event) =>
            // A fold rate cannot stand beside "never folds", so ticking the box clears the rate.
            change({
              ...draft,
              neverFolds: event.target.checked,
              foldRate: event.target.checked ? '' : draft.foldRate,
            })
          }
        />
        The opponent never folds to a bet or raise
      </label>
      <TextField
        label="Fold rate"
        field="foldRate"
        hint={foldRateHint(draft)}
        numeric
        suffix="%"
        disabled={draft.neverFolds && draft.foldRate.trim() === ''}
        value={draft.foldRate}
        onChange={(foldRate) => change({ ...draft, foldRate }, 'foldRate')}
        error={error}
      />
    </Panel>
  );
}

/** Page order of the fields, so Save focuses the first one the reader would meet. Cards come first. */
function fieldOrder(draft: SpotDraft): readonly FieldKey[] {
  return [
    'name',
    'potBefore',
    'bigBlind',
    'heroStack',
    'heroBet',
    ...draft.opponents.flatMap((opponent) =>
      (['name', 'stack', 'bet', 'range'] as const).map((field) => opponentField(opponent.key, field)),
    ),
    'foldRate',
  ];
}

/** Where the caret goes once a render settles. `add` is the Add opponent button. */
type Caret =
  | { readonly kind: 'add' }
  | { readonly kind: 'remove' | 'name' | 'hand'; readonly key: string }
  | { readonly kind: 'slot' | 'field'; readonly id: string };

// Compared attribute by attribute: a seat key read from storage may hold a quote, which breaks a selector.
function caretElement(caret: Exclude<Caret, { kind: 'add' }>): HTMLElement | null {
  const editor = document.querySelector('.prl-spot-editor');
  const find = (selector: string, wanted: (el: HTMLElement) => boolean): HTMLElement | null =>
    [...(editor?.querySelectorAll<HTMLElement>(selector) ?? [])].find(wanted) ?? null;
  switch (caret.kind) {
    case 'remove':
      return find('[data-remove]', (el) => el.dataset['remove'] === caret.key);
    case 'name':
      return find('[data-field]', (el) => el.dataset['field'] === opponentField(caret.key, 'name'));
    case 'hand':
      return find('input[type="radio"]:checked', (el) => el.getAttribute('name') === `hand-${caret.key}`);
    case 'slot':
      return find('[data-slot]', (el) => el.dataset['slot'] === caret.id);
    case 'field':
      return find('[data-field]', (el) => el.dataset['field'] === caret.id);
  }
}

// Inputs carry `data-field` before their error is drawn, so this works in the click that marks them.
function focusFirstError(errors: FieldErrors, draft: SpotDraft): boolean {
  const slot = focusSlotFor(errors, draft);
  const first = fieldOrder(draft).find((key) => errors.has(key));
  if (slot === null && first === undefined) return false;
  caretElement(slot !== null ? { kind: 'slot', id: slot } : { kind: 'field', id: first ?? '' })?.focus();
  return true;
}

function SyncNotice(props: {
  readonly sync: StoredSync;
  readonly onLoad: (spot: SavedSpot) => void;
  readonly onKeep: () => void;
}): ReactElement | null {
  const { sync, onLoad, onKeep } = props;
  if (sync.kind === 'deleted') {
    return <p className="prl-note">This spot was deleted in another tab. Saving here keeps it.</p>;
  }
  if (sync.kind !== 'changed') return null;
  return (
    <div className="prl-spot-editor__bar prl-spot-editor__sync">
      <p>This spot was changed in another tab. Your changes here are not saved yet.</p>
      <Button onClick={() => onLoad(sync.spot)}>Load that copy</Button>
      <Button onClick={onKeep}>Keep mine</Button>
    </div>
  );
}

const SAME: StoredSync = { kind: 'same' };

function LeavingBody(props: {
  readonly message: string;
  readonly linkRef: RefObject<HTMLAnchorElement | null>;
}): ReactElement {
  const { message, linkRef } = props;
  return (
    <>
      <p>{message}</p>
      <a className="prl-btn prl-btn--secondary" href="/lab/spots" ref={linkRef}>
        Your spots
      </a>
    </>
  );
}

function cardsErrorText(draft: SpotDraft, shown: FieldErrors): string | undefined {
  const parts = [
    shown.get('hole'),
    shown.get('board'),
    ...draft.opponents.map((o) => shown.get(opponentField(o.key, 'cards'))),
  ];
  return parts.filter((message) => message !== undefined).join(' ') || undefined;
}

/** Shown under the bar; a prompt's sentence is shown only while it is still true. */
export function StatusNote(props: {
  readonly text: string;
  readonly said: Said | null;
  readonly spots: readonly SavedSpot[];
}): ReactElement | null {
  const { text, said, spots } = props;
  // The bar's state line already shows a successful save, and the live region announces it.
  if (text === '' || saveSucceeded(text) || (said !== null && !stillTrue(said, spots))) return null;
  return <p className="prl-note">{text}</p>;
}

export function SpotEditor({ originals }: SpotEditorProps): ReactElement {
  const query = useSearchParams();
  // Read once per mount, from the URL: Back restores this entry's first render, not the `?id=` a save wrote.
  const [target] = useState(() => editorTarget(query));
  const store = useSpotLibrary();
  const { library, read, commit } = store;
  const fromId = target.mode === 'from' ? target.scenarioId : null;
  const original = fromId === null ? undefined : originals[fromId];
  const [editing, setEditing] = useState<Editing>({ id: null, from: original === undefined ? null : fromId });
  const [draft, setDraft] = useState<SpotDraft>(original?.draft ?? blankDraft());
  const [saved, setSaved] = useState<SpotDraft | null>(null);
  // The stored copy this tab last read or wrote, so a save never replaces one it has not seen.
  const [held, setHeld] = useState<HeldCopy>({ kind: 'unread' });
  const [missing, setMissing] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [unknownFrom, setUnknownFrom] = useState(false);
  const [loaded, setLoaded] = useState(target.mode !== 'id');
  const [active, setActive] = useState<string | null>(() => nextOpenSlot(allSlots(draft), null));
  const [pickerStatus, setPickerStatus] = useState('');
  const [saveStatus, setSaveStatus] = useState('');
  // Set when the status is a prompt's, which is shown only while storage still holds what it describes.
  const [said, setSaid] = useState<Said | null>(null);
  // Set by Load or Keep, whose buttons unmount, so the caret lands on Save rather than <body>.
  const [focusSave, setFocusSave] = useState<object | null>(null);
  // Remove and Add at the cap unmount the button pressed.
  const [caret, setCaret] = useState<Caret | null>(null);
  const [touched, setTouched] = useState<ReadonlySet<FieldKey>>(() => new Set());
  const [submitted, setSubmitted] = useState(false);
  const resolved = useRef(false);
  const keepRef = useRef<HTMLButtonElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const removalRef = useRef<HTMLButtonElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const leavingRef = useRef<HTMLAnchorElement>(null);
  const rescue = useFocusRescue();
  const cardsErrorId = useId();
  const opponentsErrorId = useId();
  const helpId = useId();
  const opponentHelp: OpponentHelpIds = {
    stack: `${helpId}-stack`,
    bet: `${helpId}-bet`,
    notModelled: `${helpId}-none`,
  };
  // No request, so Save and Duplicate work offline. `null` state, because Next passes a state carrying
  // `__NA` straight through, and its router then writes the old query back on its next history write.
  const showSpotUrl = (id: string): void =>
    window.history.replaceState(null, '', spotAddress(window.location.href, id));

  const take = useCallback((spot: SavedSpot): void => {
    setEditing({ id: spot.id, from: spot.from });
    setDraft(spot.draft);
    setSaved(spot.draft);
    setHeld({ kind: 'copy', spot });
    setActive(nextOpenSlot(allSlots(spot.draft), null));
  }, []);

  // The saved copy, once storage has been read. Runs once; later writes arrive through `sync` below.
  useEffect(() => {
    if (!library.ready || resolved.current) return;
    resolved.current = true;
    const found = savedFor(target, library.spots);
    if (target.mode === 'id' && found === undefined) {
      setMissing(true);
      return;
    }
    if (found !== undefined) {
      take(found);
      // A spot saved before a rule existed can break it, and says so at once rather than after Save.
      if (!validateDraft(found.draft).ok) setSubmitted(true);
    } else {
      setHeld({ kind: 'none' });
      if (target.mode === 'from' && original === undefined) setUnknownFrom(true);
    }
    setLoaded(true);
  }, [library, target, original, take]);

  useEffect(() => {
    if (focusSave !== null) saveRef.current?.focus();
  }, [focusSave]);

  // After the render, so the new seat's field exists and a table-level error already describes its target.
  useEffect(() => {
    if (caret === null) return;
    const target = (caret.kind === 'add' ? null : caretElement(caret)) ?? addRef.current;
    if (target === null) return;
    target.focus({ preventScroll: true });
    // Only as far as brings it into view: a removed seat's height left the next target off screen, and a
    // centred scroll jumped the page 566 to 2,073px at 390px (`focus-rescue.ts`).
    target.scrollIntoView({ block: 'nearest' });
  }, [caret]);

  const validation = validateDraft(draft);
  const errors: FieldErrors = validation.ok ? new Map() : validation.errors;
  const shown = errorsToShow(errors, touched, submitted);
  const report = useSpotReport(loaded && validation.ok ? validation.spot : null);
  const err = (key: FieldKey): string | undefined => shown.get(key);
  const linked = editing.from === null ? undefined : originals[editing.from];
  const dirty = !draftsMatch(saved, draft);
  const edited = !draftsMatch(saved ?? original?.draft ?? null, draft);
  const sync = library.ready ? syncWithStored(held, storedCopy(library.spots, editing), edited) : SAME;
  const adoptable = sync.kind === 'adopt' ? sync.spot : null;
  const cardsError = cardsErrorText(draft, shown);
  const waiting = shown.size === 0 ? errors.entries().next().value : undefined;

  const say = useCallback((message: string): void => {
    setSaid(null);
    setSaveStatus((current) => repeated(current, message));
  }, []);
  // An open prompt closes when its copy changes and takes the newer one itself, saying both in one sentence.
  const ask = useSpotPrompt({
    surface: 'editor',
    store,
    yours: edited,
    say: (next) => {
      say(next.sentence);
      setSaid(next);
    },
    show: take,
  });
  const asking = askingOn(ask.prompt)?.write ?? null;

  useEffect(() => {
    moveCaret(
      ask.focus,
      (focus) =>
        ({
          keep: keepRef.current,
          action: removalRef.current,
          stable: leavingRef.current ?? saveRef.current,
        })[focus.on],
    );
  }, [ask.focus]);

  // Another tab can unmount SyncNotice buttons, or an adopted copy can remove a focused field.
  useEffect(() => {
    if (library.ready && held.kind !== 'unread' && !leaving) rescue.rescue(saveRef.current);
  }, [library, held, leaving, rescue]);

  // Another tab saved this spot and nothing here would be lost, so the newer copy is simply shown.
  useEffect(() => {
    if (adoptable === null || asking !== null) return;
    take(adoptable);
    say('Updated with the copy saved in another tab.');
  }, [adoptable, asking, take, say]);

  const change = (next: SpotDraft, field: FieldKey | null = null): void => {
    setDraft(next);
    setSaveStatus('');
    if (field !== null)
      setTouched((current) => (current.has(field) ? current : new Set([...current, field])));
  };

  const announce = (message: string): void => setPickerStatus((current) => repeated(current, message));

  // Not through `change`, whose reset would make a repeated sentence identical to the last and unsaid.
  const editSeats = (next: SpotDraft, sentence: string, target: Caret): void => {
    setDraft(next);
    say(sentence);
    setCaret(target);
  };

  const removeSeat = (index: number): void => {
    const gone = draft.opponents[index];
    if (gone === undefined) return;
    const stays = caretAfterRemove(draft, gone.key);
    editSeats(
      removeOpponent(draft, gone.key),
      `Removed ${seatLegend(gone, index)}.`,
      stays === null ? { kind: 'add' } : { kind: 'remove', key: stays },
    );
  };

  const addSeat = (): void => {
    const next = addOpponent(draft);
    const added = next.opponents.at(-1);
    if (next === draft || added === undefined) return;
    editSeats(next, `Added ${seatLegend(added, next.opponents.length - 1)}.`, {
      kind: 'name',
      key: added.key,
    });
  };

  // A table-level error marks no field, so its caret waits for the render that describes the target.
  const showErrors = (): void => {
    setSubmitted(true);
    const seat = handSeatFor(draft);
    if (!focusFirstError(errors, draft) && errors.has('opponents') && seat !== null) {
      setCaret({ kind: 'hand', key: seat });
    }
  };

  const written = (result: WriteResult, success: string): boolean => {
    say(result.ok ? success : refusalSentence(result.reason));
    return result.ok;
  };

  // A tab with nothing to lose shows the other copy at once, so the adopt above cannot hide the refusal.
  const refuseSave = (conflict: SavedSpot): void => {
    const { show, sentence } = saveRefusal(edited);
    if (show) take(conflict);
    say(sentence);
  };

  // Until storage is read, `library.spots` is empty, and writing it would erase every saved spot.
  const save = (): void => {
    if (!library.ready) return;
    if (!validation.ok) {
      say(refusedSentence(errors, 'save'));
      showErrors();
      return;
    }
    const next = saveSpot(read().spots, { ...editing, held, draft }, Date.now(), () => newSpotId());
    if ('conflict' in next) {
      refuseSave(next.conflict);
      return;
    }
    if (!written(commit(next.spots), SAVE_CONFIRMATION)) return;
    take(next.saved);
    const builtIn = next.saved.from !== null && originals[next.saved.from] !== undefined;
    if (!builtIn) showSpotUrl(next.saved.id);
  };

  const duplicate = (): void => {
    if (!library.ready) return;
    if (!validation.ok) {
      say(refusedSentence(errors, 'copy'));
      showErrors();
      return;
    }
    const next = duplicateDraft(read().spots, draft, Date.now(), () => newSpotId());
    if (!written(commit(next.spots), 'Saved a copy. You are now editing the copy.')) {
      return;
    }
    take(next.saved);
    showSpotUrl(next.saved.id);
  };

  const confirm = (): void => {
    const done = ask.confirm();
    if (done === null) return;
    const back = done.copy.from === null ? undefined : originals[done.copy.from];
    if (done.write === 'delete' || back === undefined) {
      setLeaving(true);
      setHeld({ kind: 'none' });
      setEditing({ id: null, from: null });
      window.location.assign('/lab/spots');
      return;
    }
    setEditing({ id: null, from: done.copy.from });
    setDraft(back.draft);
    setSaved(null);
    setHeld({ kind: 'none' });
    setActive(nextOpenSlot(allSlots(back.draft), null));
  };

  const onPick = (card: number): void => {
    const slots = allSlots(draft);
    announce(pickMessage(slots, active, card));
    const result = pickCard(slots, active, card);
    if (result.placed === null) return;
    change(withSlotCard(draft, result.placed.id, card));
    setActive(result.active);
  };

  const onRemove = (id: string): void => {
    const slot = allSlots(draft).find((candidate) => candidate.id === id);
    const result = removeCard(allSlots(draft), id);
    change(withSlotCard(draft, id, null));
    setActive(result.active);
    if (slot?.card != null) announce(`${cardName(slot.card)} removed from ${slot.label}.`);
  };

  if (missing) {
    return (
      <div className="prl-spot-editor prl-empty">
        <p>This spot is not saved in this browser. It may have been deleted, or saved in another browser.</p>
        <a className="prl-btn prl-btn--secondary" href="/lab/spots">
          Your spots
        </a>
      </div>
    );
  }

  // An edit of a built-in this page still has. One whose built-in is gone is the player's own spot.
  const ownEdit = editing.id !== null && linked !== undefined;
  return (
    <div
      className={leaving ? 'prl-spot-editor prl-empty' : 'prl-spot-editor'}
      onBlurCapture={rescue.onBlurCapture}
      onFocusCapture={rescue.onFocusCapture}
    >
      <p className="prl-live-region" role="status" aria-live="polite">
        {saveStatus}
      </p>
      {leaving ? (
        <LeavingBody message={saveStatus || 'Deleted.'} linkRef={leavingRef} />
      ) : (
        <>
          <EditorNotes
            notice={library.notice}
            unknownFrom={unknownFrom}
            orphan={editing.from !== null && linked === undefined}
            linked={linked?.title ?? null}
            ownEdit={ownEdit}
            setsRaiseAside={linked?.setsRaiseAside === true}
          />

          <SyncNotice
            sync={sync}
            onLoad={(spot) => {
              take(spot);
              say('Loaded the copy saved in another tab.');
              setFocusSave({});
            }}
            onKeep={() => {
              // Storage now, not the copy the notice drew: another tab may have saved again since.
              const kept = keepMine(read().spots, editing);
              setEditing(kept.editing);
              setHeld(kept.held);
              say(kept.sentence);
              setFocusSave({});
            }}
          />
          <EditorBar
            confirming={asking}
            ready={library.ready}
            ownEdit={ownEdit}
            saved={editing.id !== null}
            dirty={dirty}
            status={saveStatus}
            refs={{ keep: keepRef, save: saveRef, removal: removalRef }}
            onSave={save}
            onDuplicate={duplicate}
            onAsk={(write) => {
              if (held.kind === 'copy') ask.open(write, held.spot);
            }}
            onCancel={ask.cancel}
            onConfirmed={confirm}
          />
          <StatusNote text={saveStatus} said={said} spots={library.spots} />

          <div className="prl-spot-editor__layout">
            <div className="prl-spot-editor__inputs">
              <NumbersGlance state={report} waiting={waiting?.[0]} />
              <Panel title="Cards" headingLevel={2} className="prl-spot-editor__cards">
                <div data-tour="hand-board">
                  {/* Above the slots, because below the 52-card deck it sat a screen away from them at 390px. */}
                  <ErrorLine id={cardsErrorId} message={cardsError} />
                  <CardPicker
                    groups={pickerGroups(draft)}
                    active={active}
                    onSelectSlot={setActive}
                    onPick={onPick}
                    onRemove={onRemove}
                    status={pickerStatus}
                    {...(cardsError === undefined ? {} : { errorId: cardsErrorId })}
                  />
                  <div className="prl-btn-row prl-spot-editor__card-tools">
                    <Button
                      size="sm"
                      onClick={() => {
                        change(clearBoard(draft));
                        setActive('flop1');
                        announce('Board cleared.');
                      }}
                    >
                      Clear board
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => {
                        const next = randomHand(draft);
                        change(next);
                        setActive(nextOpenSlot(allSlots(next), 'hole2'));
                        const { hole1, hole2 } = next.cards;
                        if (hole1 !== null && hole2 !== null) {
                          announce(`Dealt ${cardName(hole1)} and ${cardName(hole2)}.`);
                        }
                      }}
                    >
                      Random hand
                    </Button>
                  </div>
                </div>
              </Panel>

              <PotPanel draft={draft} err={err} change={change} />

              <Panel title="Opponents" headingLevel={2}>
                <OpponentHelp ids={opponentHelp} />
                <ol className="prl-spot-editor__opponents">
                  {draft.opponents.map((opponent, index) => (
                    <li key={opponent.key}>
                      <OpponentFields
                        opponent={opponent}
                        index={index}
                        removable={draft.opponents.length > 1}
                        errors={shown}
                        tableErrorId={err('opponents') === undefined ? undefined : opponentsErrorId}
                        help={opponentHelp}
                        onChange={(edit, field) =>
                          change(
                            updateOpponent(draft, opponent.key, edit),
                            field === null ? null : opponentField(opponent.key, field),
                          )
                        }
                        onRemove={() => removeSeat(index)}
                      />
                    </li>
                  ))}
                </ol>
                <ErrorLine id={opponentsErrorId} message={err('opponents')} />
                {validation.ok && !validation.dealChecked ? (
                  <p className="prl-note">
                    These ranges could not be checked. They overlap too much to tell quickly whether every
                    opponent can be dealt a hand at once.
                  </p>
                ) : null}
                {draft.opponents.length < MAX_OPPONENTS ? (
                  <Button size="sm" ref={addRef} onClick={addSeat}>
                    Add opponent
                  </Button>
                ) : (
                  <p className="prl-note">{`${MAX_OPPONENTS} opponents is the most the analysis handles.`}</p>
                )}
              </Panel>

              <AssumptionsPanel draft={draft} error={err('foldRate')} change={change} />
            </div>

            <ResultSection state={report} waiting={waiting?.[1] ?? null} />
          </div>
        </>
      )}
    </div>
  );
}

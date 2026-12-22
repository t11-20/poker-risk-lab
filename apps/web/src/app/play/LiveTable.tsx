'use client';

/**
 * The client boundary for `/play`. Everything below the connection panel is drawn from the server's
 * `state` frames. Seats, legal actions and sizer bounds are the server's. This component only asks.
 * Each socket close code gets its own sentence and control (`describeClose` in `lib/table-socket.ts`),
 * because codes like `4401` and `4403` are not "try again".
 */

import type { LegendDifficulty } from '@prl/contracts';
import {
  Button,
  Callout,
  cx,
  formatUnits,
  Panel,
  type TableAction,
  type TableRoster,
  useChangeWatch,
  useFocusRescue,
  usePrefersReducedMotion,
} from '@prl/ui';
import Link from 'next/link';
import {
  type FormEvent,
  type ReactElement,
  type RefObject,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { SteadyText } from '@/components/SteadyText.tsx';
import { TableOverNotice } from '@/components/TableOverNotice.tsx';
import { TableStage, type TableStageStatus, type TableStageStatusShape } from '@/components/TableStage.tsx';
import { UnitsReset } from '@/components/UnitsReset.tsx';
import { busySentence, timeLeft } from '@/lib/busy-signup.ts';
import { coachWaitReason, offersCoachRetry, reviewHrefFor } from '@/lib/coach-body.ts';
import {
  type BustEpisode,
  type BustMoment,
  canDealNext,
  nextBustEpisode,
  showsBustNotice,
  type TableOver,
} from '@/lib/deal-next.ts';
import {
  anchorAfterFollow,
  type Glide,
  glideAfterScroll,
  glideAhead,
  glideIsLive,
  glideOffCourse,
  inFlowFollowDelta,
  readerScrolledAway,
  STILL_MS,
  showdownKeep,
  sizerFollowDelta,
  type WatchGeometry,
  watchDelta,
} from '@/lib/follow-the-table.ts';
import { LEGENDS_PATH, legendMatchHref, PLAY_PATH } from '@/lib/legend-links.ts';
import { describeTable } from '@/lib/table-description.ts';
import { INVITE_CODE_EXAMPLE, MAX_INVITE_CODE_INPUT } from '@/lib/table-rooms.ts';
import { closeIsQuiet, type TableSocketStatus } from '@/lib/table-socket.ts';
import { keepLabel } from '@/lib/table-switch.ts';
import { type LiveTable as LiveTableModel, type SwitchWarning, useLiveTable } from '@/lib/use-live-table.ts';
import { EnrolmentRefusal } from './EnrolmentRefusal.tsx';

/**
 * Used only when this page opened an Expert match itself. A `coach_not_available` refusal carries no
 * difficulty, and plain `/play` can reuse an Expert room, so it gets the server's words instead.
 * `useLiveTable` decides which (see `CoachOff`).
 */
const EXPERT_COACH_REASON = 'The Coach is off at Expert. Its analysis is in the hand’s review afterwards.';

/** The server's words plus where the analysis is. It names no difficulty. */
function refusedCoachReason(serverReason: string): string {
  return `${serverReason} The full analysis is in the hand’s review afterwards.`;
}

function coachOffReason(off: NonNullable<LiveTableModel['coachOff']>): string {
  return off.kind === 'expertLegends' ? EXPERT_COACH_REASON : refusedCoachReason(off.serverReason);
}

function coachUnavailableReasonOf(live: LiveTableModel): string | undefined {
  if (live.coachOff !== null) return coachOffReason(live.coachOff);
  return coachWaitReason(live.table.view, { isMyTurn: live.isMyTurn, problem: live.coachProblem });
}

/** Not how to start: the connection card above already says what "Deal me in" does. */
const IDLE_TABLE_MESSAGE = 'Nothing has been dealt yet.';

// A `return` of this sentence is wider than the column limit, and the warning test reads it whole.
const BOT_TABLE_IDLE =
  'Press “Deal me in” to sit at your bot table. No sign-up needed. A new table starts with 1,000 units.';

const STATUS_LEDE: Readonly<Record<TableSocketStatus, string>> = {
  connecting: 'Connecting to the table…',
  handshaking: 'Connected. Loading the table…',
  live: 'Live. Connected to the table.',
  reconnecting: 'The connection dropped. Reconnecting. The table is kept.',
  closed: 'Not connected.',
};

export function stageStatusOf(
  live: Pick<LiveTableModel, 'busySignup' | 'closed' | 'phase' | 'status' | 'table'>,
): TableStageStatus {
  if (live.closed !== null && !live.closed.retryable) return 'error';
  if (live.phase === 'failed') return 'error';
  if (live.phase === 'idle') return 'idle';
  // A welcome opens the transport. Only a state frame can confirm there is no hand yet.
  if (live.table.view === null) {
    if (live.table.revision > 0) return 'undealt';
    // No table is on its way while the sign-up waits, so "Loading the table" would be false.
    return live.busySignup === null ? 'loading' : 'idle';
  }
  if (live.table.betweenHands || live.table.view.street === 'complete') return 'complete';
  return 'ready';
}

function tableRoster(table: Pick<LiveTableModel['table'], 'room' | 'userId'>): TableRoster | undefined {
  return table.room === null ? undefined : { room: table.room, viewerId: table.userId };
}

/** A state frame always carries its room; undealt without one means the client invariant broke. */
function requiredRoster(roster: TableRoster | undefined): TableRoster {
  if (roster === undefined) throw new Error('undealt table state arrived without its room');
  return roster;
}

export function liveStageShape(
  status: TableStageStatus,
  table: Pick<LiveTableModel['table'], 'room' | 'userId'>,
): TableStageStatusShape {
  const roster = tableRoster(table);
  if (status === 'undealt') return { status, roster: requiredRoster(roster) };
  return roster === undefined ? { status } : { status, roster };
}

interface ConnectionPanelProps {
  readonly live: LiveTableModel;
  /** True on `/play?profile=…`: a match against one AI Legends style rather than the bot table. */
  readonly inLegendMatch?: boolean;
}

/**
 * This is the page's only `role="status"` region. A failed setup never opens a socket, so the failed
 * branch must come before the null-status line or a screen reader hears "Ready to connect". It stays
 * short because `TableStage`'s `role="alert"` and the callout below already carry the reason.
 */
function statusSentence(live: LiveTableModel, inLegendMatch: boolean): string {
  if (live.switchWarning !== null) {
    return 'Nothing has been opened or closed. Choose below which table to keep.';
  }
  // Fixed for the whole wait, because a live region reads out every change. The hint line counts down.
  if (live.busySignup?.state === 'waiting') return busySentence(live.busySignup.seconds);
  if (live.busySignup?.state === 'stillBusy') return live.busySignup.message;
  if (live.phase === 'idle' && live.resuming) return 'Reconnecting you to the table you were at.';
  if (live.phase === 'idle' && inLegendMatch) {
    return 'Press “Deal me in” to play this style. No sign-up needed. A new match starts with 1,000 units.';
  }
  if (live.phase === 'idle') {
    // A held table is reused when one exists. Only a new table starts at 1,000 units.
    return BOT_TABLE_IDLE;
  }
  if (live.phase === 'preparing') {
    return 'Setting up your table…';
  }
  if (live.phase === 'failed') return 'The table could not be prepared. The reason is below.';
  return live.status === null ? 'Ready to connect.' : STATUS_LEDE[live.status];
}

/**
 * While a bust hides the hint, the sentence the restack will bring back, kept hidden in its place so the
 * table below does not move under the reader's focus. Null when nothing is hidden.
 */
export function reservedHint(live: HintInput): string | null {
  if (!live.outOfUnits || hintSentence(live) !== '') return null;
  const restored = hintSentence({ ...live, outOfUnits: false });
  return restored === '' ? null : restored;
}

/** Why no deal is offered when nobody else at the table has units. */
function tableOverSentence(over: TableOver): string {
  return over.kind === 'won'
    ? 'Every opponent is out of units.'
    : 'A hand needs another seated player with units.';
}

/** Empty in the lobby, where the status line above already says how to start. */
export function hintSentence(live: HintInput): string {
  if (live.phase === 'idle') return '';
  if (live.phase !== 'ready' || live.status !== 'live') return 'The table opens once connected.';
  if (live.dealingIn) {
    return live.table.seat === null && live.readerSeat !== null
      ? `Taking seat ${String(live.readerSeat + 1)} and dealing a hand.`
      : 'Dealing a hand.';
  }
  if (live.outOfUnits && live.table.betweenHands) return '';
  if (live.table.revision === 0 && live.table.view === null) return 'Loading the table…';
  if (live.table.seat === null) {
    // Not a constant seat. At a room reached by invite code seat 1 is the owner's.
    return live.readerSeat === null
      ? 'Every seat is taken.'
      : `Seat ${String(live.readerSeat + 1)} is open — take it to join.`;
  }
  if (live.tableOver !== null) return tableOverSentence(live.tableOver);
  if (live.table.view === null) return 'No hand is in progress.';
  if (live.table.betweenHands) {
    return 'Between hands. Deal when ready.';
  }
  return live.isMyTurn
    ? 'A hand is in progress — your turn.'
    : 'A hand is in progress — waiting for another seat.';
}

function ConnectionNotices({ live }: ConnectionPanelProps): ReactElement {
  const { closed, table, setupError } = live;
  return (
    <>
      {/*
        This page refusing a frame that carried hole cards it should not have
        (`lib/hole-card-entitlement.ts`). It sits above `closed` because the disconnection follows from it.
      */}
      {table.dataRefusal === null ? null : (
        <div role="alert">
          <Callout tone="warning" title="This table stopped: the server sent cards it should not have">
            {table.dataRefusal}
          </Callout>
        </div>
      )}
      {setupError === null ? null : (
        <Callout tone="warning" title="The table could not be prepared">
          {setupError}
        </Callout>
      )}
      {closed === null ? null : (
        <Callout tone={closeIsQuiet(closed) ? 'note' : 'warning'} title={closed.title}>
          {closed.detail}
        </Callout>
      )}
      {/* Refusals mount only with a notice because an alert fires on insertion. */}
      {table.notice !== null && table.noticeCode === 'enrolment_required' ? (
        <EnrolmentRefusal message={table.notice} />
      ) : null}
      {table.notice !== null && table.noticeCode !== 'enrolment_required' ? (
        <div role="alert">
          <Callout tone="warning" title="The server refused something">
            {table.notice}
          </Callout>
        </div>
      ) : null}
    </>
  );
}

/**
 * The set of controls on screen, as a string, so the focus rescue fires when a control is replaced
 * inside one `ready`/`live` pair ("Take seat 2" becoming "Deal the next hand").
 */
function controlsSignature(live: ConnectionPanelProps['live']): string {
  return [
    live.phase,
    offersTryNow(live) ? 'try-now' : 'no-try-now',
    live.status ?? 'none',
    live.table.revision > 0 ? 'snapshot' : 'no-snapshot',
    live.closed?.action ?? 'none',
    live.table.seat !== null ? 'seated' : 'standing',
    live.readerSeat === null ? 'full' : 'free',
    live.table.betweenHands ? 'between' : 'in-hand',
    live.dealingIn ? 'dealing-in' : 'manual',
    live.join.state,
    live.switchWarning === null ? 'no-switch' : 'switch',
  ].join('/');
}

function offersTryNow({ busySignup }: Pick<LiveTableModel, 'busySignup'>): boolean {
  return busySignup !== null && busySignup.state !== 'stillBusy';
}

function dealNextOf(live: LiveTableModel): boolean {
  return canDealNext({
    live: live.status === 'live' && live.table.revision > 0,
    dealingIn: live.dealingIn,
    seated: live.table.seat !== null,
    betweenHands: live.table.betweenHands,
    outOfUnits: live.outOfUnits,
    tableOver: live.tableOver,
  });
}

type TakeSeatInput = Pick<LiveTableModel, 'status' | 'dealingIn' | 'readerSeat' | 'sit'> & {
  readonly table: Pick<LiveTableModel['table'], 'revision' | 'seat'>;
};

export function takeSeatOffer({
  status,
  dealingIn,
  readerSeat,
  sit,
  table,
}: TakeSeatInput): ReactElement | undefined {
  if (status !== 'live' || table.revision <= 0 || dealingIn || table.seat !== null || readerSeat === null) {
    return undefined;
  }
  return (
    <Button variant="primary" onClick={sit}>
      {`Take seat ${String(readerSeat + 1)}`}
    </Button>
  );
}

/**
 * Every control here is conditional, so pressing one usually unmounts it. Focus then goes to the panel's
 * status line. The private-table flows sit inside the same rescue, because "Start a private table…"
 * unmounts too.
 */
export function ConnectionControls({
  live,
  inLegendMatch = false,
  fallbackRef,
}: ConnectionPanelProps & { readonly fallbackRef: RefObject<HTMLParagraphElement | null> }): ReactElement {
  const { phase, closed, table } = live;
  const isLive = live.status === 'live';
  const seated = table.seat !== null;
  const canDealFirst = table.view === null && dealNextOf(live);

  const signature = controlsSignature(live);
  const controlsChanged = useChangeWatch(signature);
  const focus = useFocusRescue();
  useEffect(() => {
    if (controlsChanged(signature)) focus.rescue(fallbackRef.current);
  }, [controlsChanged, signature, focus, fallbackRef]);

  return (
    <div
      className="prl-play__controls"
      onBlurCapture={focus.onBlurCapture}
      onFocusCapture={focus.onFocusCapture}
    >
      {live.switchWarning === null ? null : <SwitchTablesNotice live={live} warning={live.switchWarning} />}
      <p className="prl-btn-row">
        {(phase === 'idle' || phase === 'failed') && live.switchWarning === null ? (
          <Button variant="primary" onClick={live.start}>
            {phase === 'failed' ? 'Try again' : 'Deal me in'}
          </Button>
        ) : null}

        {/* Kept through the try, and `aria-disabled` not `disabled`, so a press does not drop the focus. */}
        {offersTryNow(live) ? (
          <Button
            variant="primary"
            aria-disabled={live.busySignup?.state === 'trying' ? true : undefined}
            onClick={live.busySignup?.state === 'waiting' ? live.busySignup.tryNow : undefined}
          >
            Try now
          </Button>
        ) : null}

        {closed?.action === 'signIn' ? (
          <Button variant="primary" onClick={live.startFreshTable}>
            Start a guest session
          </Button>
        ) : null}

        {closed?.action === 'reload' ? (
          <Button variant="primary" onClick={() => window.location.reload()}>
            Reload this page
          </Button>
        ) : null}

        {/* Hidden while "Deal me in" runs, so they cannot send a second `sit` or deal. */}
        {takeSeatOffer(live)}

        {canDealFirst ? (
          <Button variant="primary" onClick={live.deal}>
            Deal a hand
          </Button>
        ) : null}

        {isLive && seated ? (
          <Button variant="secondary" onClick={live.stand}>
            Stand up
          </Button>
        ) : null}

        {isLive && !seated && inLegendMatch ? (
          <Link className="prl-btn prl-btn--secondary prl-btn--md" href={LEGENDS_PATH}>
            Choose another opponent
          </Link>
        ) : null}
      </p>

      <OtherTables live={live} inLegendMatch={inLegendMatch} />
    </div>
  );
}

const OPEN_TABLE: Readonly<Record<SwitchWarning['other']['kind'], readonly [string, string]>> = {
  botTable: ['the bot table', 'another bot table'],
  legendMatch: ['a Legends match', 'another Legends match'],
};

function switchSentence(warning: SwitchWarning): string {
  const { other, starting, startsWith } = warning;
  const name = OPEN_TABLE[other.kind][other.kind === starting ? 1 : 0];
  const open = other.stack === null ? 'open' : `open with ${formatUnits(other.stack)}`;
  const action = starting === 'botTable' ? 'Starting the bot table' : 'Starting this match';
  return (
    `You have ${name} ${open}. ${action} closes it, and the new table starts with ` +
    `${formatUnits(startsWith)}. Units do not carry over between tables.`
  );
}

/**
 * Only the text is the alert. An alert holding controls is an alertdialog, which would take focus,
 * and the rescue in `ConnectionControls` already puts it on the status line. A match still running is
 * gone back to on its own page, which reconnects to it. A finished one has nothing to go back to.
 */
function SwitchTablesNotice({
  live,
  warning,
}: ConnectionPanelProps & { readonly warning: SwitchWarning }): ReactElement {
  const keep = keepLabel(warning.other, warning.starting);
  const match = warning.other.kind === 'legendMatch' ? warning.other.match : null;
  return (
    <Callout tone="warning" title="Switching tables resets your units">
      <div role="alert">
        <p>{switchSentence(warning)}</p>
      </div>
      <p className="prl-btn-row">
        <Button variant="secondary" onClick={live.confirmSwitch}>
          {`Close it and start with ${formatUnits(warning.startsWith)}`}
        </Button>
        {warning.other.kind === 'botTable' ? (
          <Link
            className="prl-btn prl-btn--secondary prl-btn--md"
            href={PLAY_PATH}
            onClick={live.stayAtOtherTable}
          >
            {keep}
          </Link>
        ) : match === null ? (
          <Button variant="secondary" onClick={live.keepOtherTable}>
            {keep}
          </Button>
        ) : (
          <Link
            className="prl-btn prl-btn--secondary prl-btn--md"
            href={legendMatchHref(match.profileId, match.difficulty)}
            onClick={live.stayAtOtherTable}
          >
            {keep}
          </Link>
        )}
      </p>
    </Callout>
  );
}

/**
 * In a legend match, a link instead of the private-table flows. They switch the room without changing
 * the URL, and the heading and Coach rule are rendered from the URL.
 */
function OtherTables({ live, inLegendMatch = false }: ConnectionPanelProps): ReactElement {
  return inLegendMatch ? (
    <p className="prl-note">
      To play with somebody you know, <Link href="/play">open the bot table</Link> and start or join a private
      table from there.
    </p>
  ) : (
    <PlayWithSomebody live={live} />
  );
}

function PlayWithSomebody({ live }: ConnectionPanelProps): ReactElement {
  const { phase } = live;
  return (
    <details className="prl-disclose">
      <summary className="prl-disclose__summary">Play with somebody you know</summary>
      <div className="prl-disclose__body">
        <p className="prl-note">
          A private table has free seats and an invite code to share. The players choose their seats and deal
          each hand themselves.
        </p>
        {/* A separate room, because the bot table fills five of six seats. See `FRIENDS_TABLE_REQUEST`. */}
        {phase === 'idle' || phase === 'ready' || phase === 'failed' ? (
          <p className="prl-btn-row">
            <Button variant="secondary" onClick={live.startPrivateTable}>
              Start a private table
            </Button>
          </p>
        ) : null}
        {/* Keyed by the code, so a new code scrolls into view and drops a stale "Copied". */}
        {live.inviteCode === null ? null : <InviteCode code={live.inviteCode} key={live.inviteCode} />}
        <JoinByInviteCode live={live} />
      </div>
    </details>
  );
}

/**
 * The server stores only `sha256(code)`, so `POST /rooms` is the one time the code exists. It lives in
 * React state only, never in storage or the URL, so a reload loses it on purpose. On arrival it is
 * scrolled in by its nearest edge (it measured under the phone's 780px Coach peek). Focus is left to
 * the rescue in `ConnectionControls`.
 */
function InviteCode({ code }: { readonly code: string }): ReactElement {
  const [copied, setCopied] = useState<'idle' | 'done' | 'failed'>('idle');
  const block = useRef<HTMLDivElement | null>(null);
  const reduced = usePrefersReducedMotion();

  useEffect(() => {
    const element = block.current;
    if (element === null || inView(element)) return;
    element.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
  }, [reduced]);

  const copy = (): void => {
    // The Clipboard API is missing over plain HTTP off localhost and in some webviews.
    if (typeof navigator === 'undefined' || navigator.clipboard === undefined) {
      setCopied('failed');
      return;
    }
    void navigator.clipboard.writeText(code).then(
      () => setCopied('done'),
      () => setCopied('failed'),
    );
  };

  return (
    <div className="prl-play__invite" ref={block}>
      <p className="prl-label">Invite code — shown once</p>
      <p className="prl-play__invite-code">
        <code className="prl-mono">{code}</code>
      </p>
      <p className="prl-btn-row">
        <Button variant="secondary" size="sm" onClick={copy}>
          Copy the code
        </Button>
        {/* Present and empty from the start. Screen readers miss a region that mounts with its text. */}
        <span className="prl-note" role="status">
          {copied === 'done'
            ? 'Copied to the clipboard.'
            : copied === 'failed'
              ? 'This browser would not let the page use the clipboard. Select the code above and copy it.'
              : ''}
        </span>
      </p>
      <p className="prl-note">
        Anybody with this code can join this table. Only a hash of it is kept, and this browser does not store
        it, so it cannot be shown again. If you lose it, start a fresh table and share the new one. Nothing is
        at stake: the units are free and worth nothing.
      </p>
    </div>
  );
}

/**
 * A real `<form>` so Enter submits. The button is not disabled for a short code, because
 * `normaliseInviteCode` returns a sentence saying what is wrong, announced with the field.
 */
function JoinByInviteCode({ live }: ConnectionPanelProps): ReactElement {
  const [code, setCode] = useState('');
  const fieldId = useId();
  const hintId = `${fieldId}-hint`;
  const errorId = `${fieldId}-error`;
  const refused = live.join.state === 'refused';

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    live.joinByInviteCode(code);
  };

  return (
    <form className="prl-play__join" onSubmit={onSubmit}>
      <div className="prl-field">
        <label className="prl-field__label" htmlFor={fieldId}>
          Join a private table with an invite code
        </label>
        <input
          className="prl-input prl-mono"
          id={fieldId}
          name="inviteCode"
          type="text"
          autoComplete="off"
          spellCheck={false}
          maxLength={MAX_INVITE_CODE_INPUT}
          placeholder={INVITE_CODE_EXAMPLE}
          aria-describedby={refused ? `${errorId} ${hintId}` : hintId}
          aria-invalid={refused ? true : undefined}
          value={code}
          onChange={(event) => setCode(event.target.value)}
        />
        {refused ? (
          <p className="prl-field__error" id={errorId}>
            <span aria-hidden="true">{'▲ '}</span>
            {live.join.state === 'refused' ? live.join.message : ''}
          </p>
        ) : null}
        <p className="prl-field__hint" id={hintId}>
          Type the code you were given. Spaces and lower case are fine. Keep the hyphens, because they are
          part of the code.
        </p>
      </div>
      <p className="prl-btn-row">
        <Button variant="secondary" type="submit" disabled={live.join.state === 'joining'}>
          {live.join.state === 'joining' ? 'Joining…' : 'Join that table'}
        </Button>
      </p>
      <p className="prl-note" role="status">
        {live.join.state === 'joined' ? `Joined ${live.join.roomName}. Take a seat to be dealt in.` : ''}
      </p>
    </form>
  );
}

/** Text beside the status line, never in it, so a screen reader is not told every second. */
function TimeLeft({ untilMs }: { readonly untilMs: number }): ReactElement {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(tick);
  }, []);
  return <>{timeLeft(untilMs, now)}</>;
}

function ConnectionPanel({
  live,
  inLegendMatch = false,
  statusRef,
  onStartFresh,
}: ConnectionPanelProps & {
  /** Focus target for the rescue. `tabIndex={-1}` adds no tab stop. */
  readonly statusRef: RefObject<HTMLParagraphElement | null>;
  readonly onStartFresh: () => void;
}): ReactElement {
  const room = live.table.room;
  const isLive = live.status === 'live';
  const hint = hintSentence(live);
  const reserved = reservedHint(live);
  const { busySignup } = live;

  return (
    <Panel
      className={cx('prl-play__connection', isLive && 'prl-play__connection--live')}
      title="This table"
      tone="inset"
      actions={
        live.phase === 'ready' ? (
          <Button variant="ghost" size="sm" onClick={onStartFresh}>
            Start a fresh table
          </Button>
        ) : null
      }
    >
      {/*
        A polite region for the transport, separate from the table's region for the hand. `play.css`
        puts the two lines side by side above 900px.
      */}
      <div className="prl-play__connection-lines">
        {/*
          Labelled because focus lands here, and `role="status"` takes no name from its contents
          (ax-assertions 3.2). The label names the place, the sentence the transport.
        */}
        <p
          aria-label="Where the table has got to"
          role="status"
          className="prl-note"
          ref={statusRef}
          tabIndex={-1}
        >
          {statusSentence(live, inLegendMatch)}
        </p>

        {/*
          Not a live region on purpose. The hint flips on every action, and `TableStage`'s turn region
          already announces the turn with the figures in it.
        */}
        {hint === '' && reserved === null ? null : (
          <p
            className="prl-note prl-play__connection-hint"
            aria-hidden={reserved === null ? undefined : true}
          >
            {busySignup?.state === 'waiting' ? (
              <TimeLeft key={busySignup.untilMs} untilMs={busySignup.untilMs} />
            ) : (
              (reserved ?? hint)
            )}
          </p>
        )}
      </div>

      <ConnectionNotices live={live} />
      <ConnectionControls live={live} inLegendMatch={inLegendMatch} fallbackRef={statusRef} />

      {room === null ? null : (
        // A `div` per pair, so a wrapping row never strands a label from its value.
        <dl className="prl-stat__pair prl-play__facts">
          <div className="prl-play__fact">
            <dt className="prl-label">Room</dt>
            <dd>{describeTable(room, live.table.userId)}</dd>
          </div>
          <div className="prl-play__fact">
            <dt className="prl-label">Blinds</dt>
            <dd>{`${String(room.smallBlind)} / ${String(room.bigBlind)} units`}</dd>
          </div>
          <div className="prl-play__fact">
            <dt className="prl-label">Your seat</dt>
            <dd>{seatFactText({ seat: live.table.seat })}</dd>
          </div>
        </dl>
      )}
    </Panel>
  );
}

/** The number alone, because the label already says "Your seat". */
export function seatFactText({ seat }: { readonly seat: number | null }): string {
  if (seat === null) return 'watching';
  return String(seat + 1);
}

function inView(element: HTMLElement): boolean {
  const box = element.getBoundingClientRect();
  const root = window.getComputedStyle(document.documentElement);
  const top = Number.parseFloat(root.scrollPaddingBlockStart) || 0;
  const bottom = Number.parseFloat(root.scrollPaddingBlockEnd) || 0;
  return box.top >= top && box.bottom <= window.innerHeight - bottom;
}

function typingElsewhere(band: HTMLElement): boolean {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || band.contains(active)) return false;
  return (
    active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active.isContentEditable
  );
}

/**
 * Null unless the row is sticky, so it could cover what the reader decides with: the price and the
 * glance above it. Reads the row's `position`, not the viewport width, because a container query decides
 * it. The row comes before the sizer, so what it must clear is the last of the price and the glance, and
 * its place in flow ends where the next block starts. See `lib/follow-the-table.ts`.
 */
function stuckRowScroll(band: HTMLElement): number | null {
  const bar = band.querySelector<HTMLElement>('.prl-action-bar');
  const row = bar?.querySelector<HTMLElement>('.prl-action-bar__actions');
  if (bar == null || row == null) return null;
  if (window.getComputedStyle(row).position !== 'sticky') return null;
  const root = window.getComputedStyle(document.documentElement);
  const after = row.nextElementSibling;
  const price = bar.querySelector<HTMLElement>('.prl-action-bar__price');
  // `display: none` where the plate column holds the cards: a zero box is "not drawn", not "at 0".
  const glance = bar.querySelector<HTMLElement>('.prl-hand-glance');
  const hand = glance?.getBoundingClientRect();
  const drawn = hand !== undefined && hand.height > 0;
  const first = price ?? bar;
  const rowBox = row.getBoundingClientRect();
  const under = ((drawn ? glance : null) ?? price ?? bar).getBoundingClientRect();
  return sizerFollowDelta({
    regionTop: first.getBoundingClientRect().top,
    priceTop: price === null ? null : price.getBoundingClientRect().top,
    handTop: drawn ? hand.top : null,
    streetBottom: null,
    coverBottom: document.querySelector('.prl-shell__header')?.getBoundingClientRect().bottom ?? 0,
    sizerTop: under.top,
    sizerBottom: under.bottom,
    controlsBottom: under.bottom,
    rowFlowBottom: (after ?? bar).getBoundingClientRect()[after == null ? 'bottom' : 'top'],
    rowTop: rowBox.top,
    rowStuckTop:
      window.innerHeight - (Number.parseFloat(window.getComputedStyle(row).bottom) || 0) - rowBox.height,
    viewTop: Number.parseFloat(root.scrollPaddingBlockStart) || 0,
    viewBottom: window.innerHeight - (Number.parseFloat(root.scrollPaddingBlockEnd) || 0),
  });
}

function inFlowRowScroll(band: HTMLElement): number {
  const row = band.querySelector<HTMLElement>('.prl-action-bar__actions') ?? band;
  const field = document.querySelector<HTMLElement>('.prl-table__field');
  const rowBox = row.getBoundingClientRect();
  const fieldBox = field?.getBoundingClientRect() ?? rowBox;
  const top = (selector: string): number => {
    const tops = [...(field?.querySelectorAll(selector) ?? [])].map(
      (node) => node.getBoundingClientRect().top,
    );
    return tops.length === 0 ? fieldBox.top : Math.min(...tops);
  };
  const column = band.querySelector('.prl-play__hud')?.getBoundingClientRect();
  const root = window.getComputedStyle(document.documentElement);
  const header = document.querySelector('.prl-table__header');
  const rows = [...(header?.children ?? [])].map((row) => {
    const box = row.getBoundingClientRect();
    return [box.top, box.bottom] as const;
  });
  return inFlowFollowDelta({
    centreTop: top('.prl-table__centre'),
    platesTop: top('.prl-seat__plate'),
    tableTop: fieldBox.top,
    rowTop: rowBox.top,
    rowBottom: rowBox.bottom,
    columnBottom: column === undefined || column.height === 0 ? null : column.bottom,
    coverBottom: document.querySelector('.prl-shell__header')?.getBoundingClientRect().bottom ?? 0,
    viewTop: Number.parseFloat(root.scrollPaddingBlockStart) || 0,
    viewBottom: window.innerHeight - (Number.parseFloat(root.scrollPaddingBlockEnd) || 0),
    air: Number.parseFloat(root.fontSize) || 16,
    headerRows: rows,
  });
}

function showdownGeometry(band: HTMLElement): WatchGeometry['showdown'] {
  const glance = band.querySelector('.prl-play__showdown');
  const listed = (glance?.getBoundingClientRect().height ?? 0) > 0;
  const bar = band.querySelector('.prl-action-bar');
  const centre = band.parentElement?.querySelector('.prl-table__field .prl-table__centre');
  const revealed = band.parentElement?.querySelectorAll(
    '.prl-table__field .prl-table__opponents .prl-seat__cards .prl-card:not(.prl-card--face-down)',
  );
  return showdownKeep({
    barTop: listed && bar !== null ? bar.getBoundingClientRect().top : null,
    glanceHasBoard: (glance?.querySelector('.prl-play__showdown-pot')?.getClientRects().length ?? 0) > 0,
    centreTop: centre == null ? null : centre.getBoundingClientRect().top,
    revealedTops: Array.from(revealed ?? [], (card) => card.getBoundingClientRect().top),
  });
}

/** `ahead` is how far a running scroll still has to go, so the page is judged where it will stop. */
function watchScroll(
  band: HTMLElement,
  edge: WatchGeometry['edge'],
  readerAway: boolean,
  ahead: number,
): number {
  const table =
    document.querySelector<HTMLElement>('.prl-table__hero') ?? document.querySelector('.prl-table__field');
  if (table === null) return 0;
  const root = window.getComputedStyle(document.documentElement);
  const box = band.getBoundingClientRect();
  const showdown = edge === 'complete' ? showdownGeometry(band) : undefined;
  return watchDelta({
    bandTop: box.top - ahead,
    bandBottom: box.bottom - ahead,
    tableBottom: table.getBoundingClientRect().bottom - ahead,
    viewTop: Number.parseFloat(root.scrollPaddingBlockStart) || 0,
    viewBottom: window.innerHeight - (Number.parseFloat(root.scrollPaddingBlockEnd) || 0),
    edge,
    readerAway,
    ...(showdown === undefined
      ? {}
      : { showdown: { top: showdown.top - ahead, centreTop: showdown.centreTop - ahead } }),
  });
}

function maxScroll(): number {
  return document.documentElement.scrollHeight - window.innerHeight;
}

/** Where the reader last acted, or where the follow's own scrolls have taken them since. */
interface Anchor {
  readonly mark: (scrollY?: number) => void;
  readonly readerIsAway: () => boolean;
}

/** Kept with the stage's place on the page, because a notice above it (119px) moves both together. */
function useAnchor(band: RefObject<HTMLDivElement | null>): Anchor {
  const place = useRef<{ readonly scrollY: number; readonly stageTop: number } | null>(null);
  return useMemo(() => {
    const stageTop = (): number =>
      window.scrollY + (band.current?.parentElement?.getBoundingClientRect().top ?? 0);
    return {
      mark: (scrollY = window.scrollY) => {
        place.current = { scrollY, stageTop: stageTop() };
      },
      readerIsAway: () =>
        readerScrolledAway({
          anchor: place.current?.scrollY ?? null,
          shifted: place.current === null ? 0 : stageTop() - place.current.stageTop,
          scrollY: window.scrollY,
          maxScroll: maxScroll(),
          viewHeight: window.innerHeight,
        }),
    };
  }, [band]);
}

/**
 * A turn's row can be stuck to the window, so the turn measures a page at rest. A turn that arrived
 * mid-scroll found its buttons on screen, did nothing, and the rest of the old scroll took them off
 * (844x390, about one quick deal in three).
 */
function stopGlide(anchor: Anchor, glide: RefObject<Glide | null>): void {
  const moving = glide.current;
  glide.current = null;
  if (moving === null || !glideIsLive(moving, performance.now())) return;
  window.scrollTo({ top: window.scrollY, behavior: 'instant' });
  anchor.mark();
}

/**
 * Looks at a new turn again once the page is still. A server refusal draws its notice above the table
 * (119px), and a busy browser moves a stopped page once more (1013 to 970): each took the buttons off at
 * 844x390. Not sooner, because Chrome drops a scroll that starts while it reports another.
 */
interface TurnCheck {
  readonly until: number;
  readonly follow: () => void;
  timer: number;
}
/** The longest smooth scroll, and time for one more. */
const TURN_CHECK_MS = 1_300;

function checkWhenStill(check: RefObject<TurnCheck | null>): void {
  const turn = check.current;
  if (turn === null) return;
  window.clearTimeout(turn.timer);
  if (performance.now() <= turn.until) turn.timer = window.setTimeout(turn.follow, STILL_MS);
  else check.current = null;
}

function dropCheck(check: RefObject<TurnCheck | null>): void {
  if (check.current !== null) window.clearTimeout(check.current.timer);
  check.current = null;
}

/** Longer than a janky frame, so a scroll reported late is still matched to the input that made it. */
const READER_INPUT_MS = 400;
const SCROLL_KEYS: ReadonlySet<string> = new Set([
  'ArrowUp',
  'ArrowDown',
  'PageUp',
  'PageDown',
  'Home',
  'End',
  // Focus scrolls the page to the control it lands on.
  'Tab',
]);

/**
 * Carries the anchor along while the follow's own scroll moves the page, so the anchor is always a place
 * the page has been: a scroll the reader stops part way leaves it where they stopped.
 */
function useAnchorOnGlide(
  anchor: Anchor,
  glide: RefObject<Glide | null>,
  check: RefObject<TurnCheck | null>,
): void {
  useEffect(() => {
    let inputAt = Number.NEGATIVE_INFINITY;
    const input = (): void => {
      inputAt = performance.now();
      dropCheck(check);
    };
    const keyed = (event: KeyboardEvent): void => {
      const onControl =
        event.target instanceof HTMLElement &&
        event.target.closest('button, a, input, select, textarea, summary') !== null;
      // Space presses a control, and scrolls the page from anywhere else.
      if (SCROLL_KEYS.has(event.key) || (event.key === ' ' && !onControl)) input();
    };
    const moved = (): void => {
      const now = performance.now();
      const moving = glide.current !== null && glideIsLive(glide.current, now) ? glide.current : null;
      const readers = now - inputAt < READER_INPUT_MS;
      if (moving !== null && !(readers && glideOffCourse(moving, window.scrollY))) {
        const landed = Math.abs(window.scrollY - moving.to) < 1;
        glide.current = landed ? null : glideAfterScroll(moving, window.scrollY, now);
        anchor.mark();
      } else {
        glide.current = null;
      }
      checkWhenStill(check);
      if (check.current !== null) anchor.mark();
    };
    window.addEventListener('scroll', moved, { passive: true });
    window.addEventListener('wheel', input, { passive: true });
    window.addEventListener('touchmove', input, { passive: true });
    window.addEventListener('keydown', keyed);
    return () => {
      window.removeEventListener('scroll', moved);
      window.removeEventListener('wheel', input);
      window.removeEventListener('touchmove', input);
      window.removeEventListener('keydown', keyed);
    };
  }, [anchor, glide, check]);
}

function scrollFollowing(anchor: Anchor, glide: RefObject<Glide | null>, by: number, reduced: boolean): void {
  const from = window.scrollY;
  const to = anchorAfterFollow(from, by, maxScroll());
  const now = performance.now();
  anchor.mark(reduced ? to : from);
  glide.current = reduced ? null : { from, to, reached: from, movedAt: now, startedAt: now };
  window.scrollBy({ top: by, behavior: reduced ? 'auto' : 'smooth' });
}

/** Advanced during render, not in an effect, so the remount lands in the frame that caused it. */
function useBustEpisode(now: BustMoment): BustEpisode {
  const [episode, setEpisode] = useState<BustEpisode>(() => nextBustEpisode(null, now));
  const next = nextBustEpisode(episode, now);
  if (next !== episode) setEpisode(next);
  return next;
}

/**
 * The connection card pushes the first decision below the fold, and following the bottom of the band
 * can hide the reader's plate under the header. Focus is handled separately with `preventScroll`, and
 * `acted` marks where the reader last acted (`readerScrolledAway`).
 */
export function useFollowTheTable(
  live: LiveTableModel,
  band: RefObject<HTMLDivElement | null>,
  reduced: boolean,
): { readonly acted: () => void } {
  const view = live.table.view;
  // Set on the edge, so it changes once per turn, not per frame.
  const turnEdge = live.table.turnAnnouncement;
  const handEdge =
    live.table.seat !== null && view !== null && view.viewerSeat !== null
      ? `${view.handId}:${String(view.street === 'complete')}`
      : null;
  const watchEdge = turnEdge === '' ? handEdge : null;
  /** The hand edge at the reader's last sized decision, while the band keeps that decision's height. */
  const held = useRef<string | null>(null);
  const anchor = useAnchor(band);
  const glide = useRef<Glide | null>(null);
  const check = useRef<TurnCheck | null>(null);
  useAnchorOnGlide(anchor, glide, check);
  const handId = view?.handId ?? null;
  const anchoredHand = useRef<string | null>(null);

  // A new hand starts the reader afresh, whoever dealt it. Before the turn's effect, because a hand's
  // first frame can already be the reader's turn, and the watch below does not run on one.
  useEffect(() => {
    if (handId === null || handId === anchoredHand.current) return;
    anchoredHand.current = handId;
    anchor.mark();
  }, [handId, anchor]);

  // Standing up clears the hand edge, and the watch below runs only on one, so the hold ends here.
  useEffect(() => {
    if (handEdge !== null || held.current === null) return;
    held.current = null;
    if (band.current !== null) band.current.style.minBlockSize = '';
  }, [handEdge, band]);

  useEffect(() => {
    if (turnEdge === '') return;
    const element = band.current;
    if (element === null || typingElsewhere(element)) return;
    const readerIsAway = (): boolean => {
      stopGlide(anchor, glide);
      return anchor.readerIsAway();
    };
    const followTurn = (): void => {
      const away = readerIsAway();
      const follow = (by: number): void => scrollFollowing(anchor, glide, by, reduced);
      const sized = stuckRowScroll(element);
      if (sized !== null) {
        // The sizer and the row leave when the decision ends, and the page shrank 718px at 390x844.
        if (element.querySelector('.prl-sizer') !== null) {
          held.current = handEdge;
          element.style.minBlockSize = `${element.getBoundingClientRect().height}px`;
        }
        if (sized !== 0 && !away) follow(sized);
        return;
      }
      const by = inFlowRowScroll(element);
      if (by !== 0 && !away) follow(by);
    };
    // A flicked page coasts on with no input to tell it by, so a reader who is away is not checked again.
    const leftAlone = readerIsAway();
    followTurn();
    if (leftAlone) return;
    check.current = { until: performance.now() + TURN_CHECK_MS, follow: followTurn, timer: 0 };
    checkWhenStill(check);
    return () => dropCheck(check);
  }, [turnEdge, handEdge, band, anchor, reduced]);

  const watchedHand = useRef<string | null>(null);
  useEffect(() => {
    if (watchEdge === null) return;
    const hand = watchEdge.slice(0, watchEdge.lastIndexOf(':'));
    const dealt = hand !== watchedHand.current;
    watchedHand.current = hand;
    const element = band.current;
    if (element === null) return;
    // Released before measuring, so the end of the hand brings Deal in from an unheld band.
    const holding = held.current === watchEdge;
    if (!holding) {
      held.current = null;
      element.style.minBlockSize = '';
    }
    if (typingElsewhere(element)) return;
    const edge = holding ? 'held' : watchEdge.endsWith(':true') ? 'complete' : dealt ? 'dealt' : 'decided';
    const away = anchor.readerIsAway();
    // A running scroll is judged where it will land, and sent there again, because a tap on Fold stops
    // it: a fold just after it began left the result and Deal off a phone on its side.
    const ahead = glideAhead(glide.current, window.scrollY, maxScroll(), performance.now());
    const by = ahead + watchScroll(element, edge, away, ahead);
    if (by === 0) return;
    stopGlide(anchor, glide);
    scrollFollowing(anchor, glide, by, reduced);
  }, [watchEdge, band, anchor, reduced]);

  return {
    acted: () => {
      anchor.mark();
    },
  };
}

/** The room can release a seat while its finished hand still carries the old viewer. */
export function tableViewForSeat({
  seat,
  view,
}: Pick<LiveTableModel['table'], 'seat' | 'view'>): LiveTableModel['table']['view'] {
  if (seat !== null || view?.street !== 'complete' || view.viewerSeat === null) return view;

  const publicCards = view.result?.showdowns.find((showdown) => showdown.seat === view.viewerSeat)?.holeCards;
  return {
    ...view,
    viewerSeat: null,
    seats: view.seats.map((entry) =>
      entry.isSelf ? { ...entry, isSelf: false, holeCards: publicCards ?? null } : entry,
    ),
  };
}

export function LiveTable({
  legendMatch,
}: {
  readonly legendMatch?: {
    readonly profileId: string;
    readonly difficulty: LegendDifficulty;
  };
} = {}): ReactElement {
  const live = useLiveTable(legendMatch === undefined ? {} : { legendMatch });
  const { table } = live;
  const status = stageStatusOf(live);
  const showBust = showsBustNotice({
    outOfUnits: live.outOfUnits,
    betweenHands: table.betweenHands,
    viewerSeat: table.view?.viewerSeat,
  });
  const episode = useBustEpisode({
    roomId: table.room?.id ?? null,
    handId: table.view?.handId ?? null,
    busted: showBust,
  });
  const idle = idleCopyFor(live, status, episode.bustSeen);
  const highlighted = live.highlightedCards;
  const coachUnavailableReason = coachUnavailableReasonOf(live);
  const canRetryCoach = offersCoachRetry({
    live: live.status === 'live',
    isMyTurn: live.isMyTurn,
    coachOff: live.coachOff !== null,
    problem: live.coachProblem,
    inFlight: table.coachRequest !== null,
    decisionPending: table.pending !== null,
  });

  const statusRef = useRef<HTMLParagraphElement | null>(null);
  // Either press unmounts its button, so the caret goes to the line that announces the new table.
  const startFresh = (): void => {
    statusRef.current?.focus({ preventScroll: true });
    live.startFreshTable();
  };
  const lostMatch =
    legendMatch === undefined ? {} : { match: { ready: live.phase !== 'preparing', onStartNew: startFresh } };
  const bandNotice = (
    <>
      <UnitsReset key={episode.serial} table={{ outOfUnits: showBust, ...lostMatch }} />
      <TableOverNotice
        over={live.tableOver}
        inLegendMatch={legendMatch !== undefined}
        ready={live.phase === 'ready'}
        onStartFresh={startFresh}
      />
    </>
  );

  const decisionRef = useRef<HTMLDivElement | null>(null);
  const follow = useFollowTheTable(live, decisionRef, usePrefersReducedMotion());
  const act = (action: TableAction): void => {
    follow.acted();
    live.act(action);
  };

  return (
    <>
      <ConnectionPanel
        live={live}
        inLegendMatch={legendMatch !== undefined}
        statusRef={statusRef}
        onStartFresh={startFresh}
      />

      <TableStage
        {...liveStageShape(status, table)}
        view={tableViewForSeat(table)}
        report={live.report}
        seatNames={live.seatNames}
        turn={live.turn}
        announcement={table.announcement}
        turnAnnouncement={table.turnAnnouncement}
        submission={table.submission}
        onAct={act}
        autoActed={table.autoActed}
        decisionRef={decisionRef}
        decisionNotice={bandNotice}
        {...(dealNextOf(live) ? { dealNext: { onDeal: live.deal } } : {})}
        idleAction={status === 'complete' ? takeSeatOffer(live) : undefined}
        idleMessage={
          idle.alternatives === undefined ? (
            idle.message
          ) : (
            <SteadyText text={idle.message} alternatives={idle.alternatives} />
          )
        }
        {...(idle.title === undefined ? {} : { idleTitle: idle.title })}
        {...(coachUnavailableReason === undefined ? {} : { coachUnavailableReason })}
        {...(canRetryCoach ? { onRetryCoach: live.askCoach } : {})}
        {...(status === 'complete' ? { reviewHref: reviewHrefFor(table.view) } : {})}
        {...(highlighted.length === 0
          ? {}
          : { highlightedCards: highlighted, highlightLabel: 'part of the winning hand' })}
        {...(table.summary.length === 0 ? {} : { summary: table.summary })}
        {...(status === 'error'
          ? {
              errorMessage:
                live.closed?.detail ??
                live.setupError ??
                'The table is unreachable. Nothing was staked and nothing was sent.',
            }
          : {})}
      />
    </>
  );
}

type UndealtInput = Pick<
  LiveTableModel,
  'dealingIn' | 'outOfUnits' | 'readerSeat' | 'status' | 'tableOver'
> & {
  readonly table: Pick<LiveTableModel['table'], 'seat'>;
};

type HintInput = Pick<
  LiveTableModel,
  'dealingIn' | 'isMyTurn' | 'outOfUnits' | 'phase' | 'readerSeat' | 'status' | 'tableOver'
> & {
  readonly table: Pick<LiveTableModel['table'], 'betweenHands' | 'revision' | 'seat' | 'view'>;
};

export function undealtMessage(live: UndealtInput): string {
  if (live.status !== 'live') return 'The table continues once connected.';
  if (live.dealingIn) {
    return live.table.seat === null ? 'Taking your seat and dealing a hand.' : 'Dealing a hand.';
  }
  if (live.outOfUnits) return 'Reset your units to be dealt in.';
  if (live.table.seat !== null && live.tableOver !== null) return tableOverSentence(live.tableOver);
  if (live.table.seat !== null) return 'Deal a hand when ready.';
  if (live.readerSeat !== null) return 'Take a seat to be dealt in.';
  return 'All seats are taken. You can watch once a hand is dealt.';
}

export function idleMessageFor(live: UndealtInput, status: TableStageStatus): string {
  return status === 'undealt' ? undealtMessage(live) : IDLE_TABLE_MESSAGE;
}

/**
 * A fresh tab that found the reader's own table says so, instead of greeting a first visit. After a bust
 * with no hand to show, the undealt sentence swaps when the reset lands, so both are laid out.
 */
export function idleCopyFor(
  live: UndealtInput & Pick<LiveTableModel, 'waitingTable'>,
  status: TableStageStatus,
  bustSeen = false,
): { readonly message: string; readonly title?: string; readonly alternatives?: readonly string[] } {
  if (status === 'idle' && live.waitingTable) {
    return { message: 'Press “Deal me in” to sit back down.', title: 'Your table is waiting' };
  }
  const message = idleMessageFor(live, status);
  if (status !== 'undealt' || !bustSeen) return { message };
  return {
    message,
    alternatives: [
      undealtMessage({ ...live, outOfUnits: true }),
      undealtMessage({ ...live, outOfUnits: false }),
    ],
  };
}

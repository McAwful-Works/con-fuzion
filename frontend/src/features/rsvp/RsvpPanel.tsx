import { useQueryClient } from '@tanstack/react-query';
import { Ban, CalendarX, Check, CircleCheck, Hourglass, Lock, type LucideIcon } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { ApiError } from '../../api/client';
import type { Event } from '../../api/events';
import { useAccept, useJoin, useLeave, useSpots } from '../../api/rsvp';
import { ConfirmPanel } from '../../components/ConfirmPanel';
import { ErrorState } from '../../components/ErrorState';
import { focusAfter, whileSaving } from '../../components/focus';
import { AddToCalendar, useCanAddToCalendar } from '../events/AddToCalendar';
import { useStandingNews, type Standing } from './news';
import { formatCountdown, formatDeadline, useNow, useSignupUnlocked } from './signup';
import { useOnline } from './useOnline';
import { Bdi } from '../../components/Bdi';

/** The ID of what shows where the viewer stands. It gets the focus when their press changes that. */
const STATE = 'rsvp-state';

function LeaveEvent({
  event,
  kind,
  look = kind === 'offered' ? 'btn-ghost' : 'btn-secondary',
}: {
  event: Event;
  kind: 'confirmed' | 'waitlisted' | 'offered';
  /** The button's variant. Quieter where another action comes first. */
  look?: string;
}) {
  const leave = useLeave(event.id);
  const online = useOnline();
  const [asked, setAsked] = useState(false);
  // Not closed by `onSuccess`: that runs just before the page shows the new RSVP, so the focus would go to
  // the old one and be lost with it.
  const asking = asked && !leave.isSuccess;

  const declining = kind === 'offered';
  return (
    <>
      <button
        type="button"
        className={`btn ${look}`}
        hidden={asking}
        disabled={!online}
        onClick={() => {
          leave.reset();
          setAsked(true);
        }}
      >
        {declining ? 'Decline' : 'Leave'}
      </button>
      {asking && (
        <div ref={focusAfter(leave.isPending || leave.isSuccess, STATE)} className="w-full">
          <ConfirmPanel
            title={
              <>
                {declining ? 'Decline the spot in' : 'Leave'} “<Bdi>{event.title}</Bdi>”?
              </>
            }
            confirmLabel={declining ? 'Decline' : 'Leave'}
            cancelLabel={declining ? 'Keep the offer' : 'Stay'}
            pending={leave.isPending}
            error={leave.error}
            onCancel={() => setAsked(false)}
            onConfirm={() => leave.mutate()}
          >
            {declining ? (
              <p>
                You’ll give up the spot, and the next person in line is offered it. You can join
                again later, at the back of the line.
              </p>
            ) : kind === 'waitlisted' ? (
              <p>
                You’ll lose your place in line. You can join again later, at the back of the line.
              </p>
            ) : (
              <p>
                You’ll give up your spot, and the next person in line gets it. You can join again
                later if there’s room, otherwise at the back of the waitlist.
              </p>
            )}
          </ConfirmPanel>
        </div>
      )}
    </>
  );
}

/** A state with nothing to press: removed, cancelled or started. */
function Notice({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <p id={STATE} className="flex items-start gap-2 text-sm font-semibold">
      <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

/**
 * A spot is being held for the viewer until `expiresAt` (D-014). The countdown runs on the device
 * clock toward the server's deadline: it says "expired" the moment the deadline passes, without
 * waiting for a poll (a badly wrong clock shows it early or late; the server decides either way).
 * Screen readers get the fixed deadline and the expiry, not an announcement every second.
 * `onLapsed` gives the panel the deadline of an offer that ran out, so it can say so after the server
 * stops reporting it.
 */
function OfferedSpot({
  event,
  expiresAt,
  full,
  onLapsed,
}: {
  event: Event;
  expiresAt: string | null;
  full: boolean;
  onLapsed: (deadline: string) => void;
}) {
  const accept = useAccept(event.id);
  const online = useOnline();
  const queryClient = useQueryClient();
  const deadline = expiresAt ? Date.parse(expiresAt) : null;
  const now = useNow(1000, deadline !== null);
  const expired = deadline !== null && !Number.isNaN(deadline) && deadline <= now;

  // Ask the server what became of the offer (a read treats it as gone: D-014 rule 15).
  useEffect(() => {
    if (!expired) return;
    onLapsed(expiresAt ?? '');
    void queryClient.invalidateQueries({ queryKey: ['events'] });
  }, [expired, expiresAt, onLapsed, queryClient]);

  // The "expired" wording is the panel's, so it survives this component going away.
  if (expired) return <JoinButton key="rejoin" event={event} full={full} />;
  return (
    <div className="space-y-3">
      {/* Side by side in the phone bar; the countdown goes on top in the desktop card. */}
      <div className="flex items-center gap-3 lg:flex-col-reverse lg:items-start">
        <div className="min-w-0 flex-1">
          <p className="font-head text-lg leading-snug font-extrabold">A spot is held for you.</p>
          {deadline !== null && expiresAt && (
            <p className="text-ink-muted text-sm">Accept before {formatDeadline(expiresAt)}.</p>
          )}
        </div>
        {deadline !== null && (
          <p
            role="timer"
            aria-live="off"
            className="text-ink-muted shrink-0 text-right text-xs font-semibold lg:text-left"
          >
            Offer ends in{' '}
            <span className="font-head text-accent-text block text-2xl font-extrabold tabular-nums">
              {formatCountdown(deadline - now)}
            </span>
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <LeaveEvent event={event} kind="offered" />
        <button
          type="button"
          className="btn btn-primary flex-1"
          ref={focusAfter(!accept.isIdle, STATE)}
          disabled={!online}
          {...whileSaving(accept.isPending, () =>
            accept.mutate(undefined, {
              onError: (error) => {
                if (error instanceof ApiError && error.code === 'OFFER_EXPIRED') {
                  onLapsed(expiresAt ?? '');
                }
              },
            }),
          )}
        >
          <Check aria-hidden="true" className="size-4.5" />
          Accept spot
        </button>
      </div>
      {accept.isError && <ErrorState error={accept.error} />}
    </div>
  );
}

/** The Join button before, during and after the signup countdown. Keyed by the signup time. */
function JoinButton({
  event,
  full,
  onLocked,
}: {
  event: Event;
  full: boolean;
  /** Hears whether the button is waiting for signup to open. */
  onLocked?: (locked: boolean) => void;
}) {
  const join = useJoin(event.id);
  const online = useOnline();
  const unlocked = useSignupUnlocked(event.signupOpensAt);
  useEffect(() => {
    if (unlocked || !onLocked) return;
    onLocked(true);
    return () => onLocked(false);
  }, [unlocked, onLocked]);
  const now = useNow(1000, !unlocked);
  const remaining = event.signupOpensAt ? Date.parse(event.signupOpensAt) - now : 0;

  return (
    <div className="space-y-2">
      {!unlocked && (
        <p id={STATE} role="timer" className="text-center text-sm font-semibold">
          {remaining > 0 ? `Signup opens in ${formatCountdown(remaining)}` : 'Signup is opening…'}
        </p>
      )}
      {unlocked && full && (
        <p className="text-ink-muted text-sm">
          This event is full. Joining puts you on the waitlist, and you move up as people leave.
        </p>
      )}
      <button
        type="button"
        className="btn btn-primary w-full"
        id={unlocked ? STATE : undefined}
        ref={focusAfter(!join.isIdle, STATE)}
        disabled={!unlocked || !online}
        {...whileSaving(join.isPending, () => join.mutate())}
      >
        {!unlocked && <Lock aria-hidden="true" className="size-4.5" />}
        Join
      </button>
      {join.isError && <ErrorState error={join.error} />}
    </div>
  );
}

/**
 * The viewer's own RSVP: Join, Joined, Waitlisted #N, an offer to accept or decline, and Leave. Not
 * for the host, who holds a spot and cancels the event instead of leaving.
 */
export function RsvpPanel({ event }: { event: Event }) {
  const cancelled = event.status === 'CANCELLED';
  const spotsQuery = useSpots(event);
  const spots = spotsQuery.data;
  // `/spots` is the fresher of the two (it is polled); the event's own answers cover until it's in.
  const status = spots?.myStatus ?? event.myStatus;
  const full = (spots ?? event).spotsLeft === 0;
  // Promoted or removed since the event was loaded: its location and attendee list changed with it.
  const queryClient = useQueryClient();
  const spotsStatus = spots?.myStatus;
  useEffect(() => {
    if (spotsStatus && spotsStatus !== event.myStatus) {
      void queryClient.invalidateQueries({ queryKey: ['events', 'one', event.id] });
    }
  }, [spotsStatus, event.myStatus, event.id, queryClient]);
  const position = spots?.myPosition ?? null;
  const offerUntil = spots?.offerExpiresAt ?? null;
  // The deadline of an offer that ran out. The server soon reports no RSVP at all, so the panel keeps
  // saying so, until a newer RSVP or offer replaces it.
  const [lapsed, setLapsed] = useState<string | null>(null);
  const joinedSince = status === 'CONFIRMED' || status === 'WAITLISTED';
  const newOffer = status === 'OFFERED' && offerUntil !== null && offerUntil !== lapsed;
  if (lapsed !== null && (joinedSince || newOffer)) setLapsed(null);
  const showLapsed = lapsed !== null && !cancelled;
  const [locked, setLocked] = useState(false);
  // Only a person who can still join needs the clock, to notice that the event has started.
  const now = useNow(1000, !cancelled && status === 'NONE');
  const started = Date.parse(event.startsAt) <= now;
  const calendar = useCanAddToCalendar(event);

  const standing: Standing = showLapsed
    ? 'lapsed'
    : status === 'REMOVED'
      ? 'removed'
      : status === 'OFFERED'
        ? cancelled
          ? 'offerCancelled'
          : 'offered'
        : cancelled
          ? 'cancelled'
          : status === 'CONFIRMED'
            ? 'confirmed'
            : status === 'WAITLISTED'
              ? 'waitlisted'
              : started
                ? 'started'
                : locked
                  ? 'locked'
                  : 'open';
  const news = useStandingNews(
    // Not until `/spots` has answered: what the page shows first isn't news.
    cancelled || spotsQuery.isFetchedAfterMount ? standing : null,
    standing === 'waitlisted' ? position : standing === 'offered' ? offerUntil : null,
    STATE,
  );

  let action: ReactNode;
  if (status === 'CONFIRMED') {
    const joined = (
      <p id={STATE} className="pill pill-going lg:self-start">
        <CircleCheck aria-hidden="true" />
        Joined
      </p>
    );
    // With Add to calendar: one row in the phone bar, a stack in the desktop card.
    action = calendar ? (
      <div className="flex flex-wrap items-center gap-2 lg:flex-col lg:items-stretch lg:gap-2.5">
        {joined}
        <AddToCalendar event={event} className="flex-1" buttonClassName="btn-primary px-3" />
        <LeaveEvent event={event} kind="confirmed" look="btn-ghost max-lg:px-3" />
      </div>
    ) : (
      <div className="flex flex-wrap items-center justify-between gap-3">
        {joined}
        <LeaveEvent event={event} kind="confirmed" />
      </div>
    );
  } else if (status === 'WAITLISTED') {
    action = (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p id={STATE} className="pill pill-waitlisted">
          <Hourglass aria-hidden="true" />
          {position === null ? 'Waitlisted' : `Waitlisted #${position}`}
        </p>
        <LeaveEvent event={event} kind="waitlisted" />
      </div>
    );
  } else if (status === 'OFFERED' && cancelled) {
    // D-014 rule 16: the offer stays open until its deadline, but nothing can be accepted any more.
    action = (
      <Notice icon={CalendarX}>You were offered a spot, but this event was cancelled.</Notice>
    );
  } else if (status === 'OFFERED') {
    action = <OfferedSpot event={event} expiresAt={offerUntil} full={full} onLapsed={setLapsed} />;
  } else if (status === 'REMOVED') {
    action = <Notice icon={Ban}>You can’t rejoin this event.</Notice>;
  } else if (cancelled) {
    action = <Notice icon={CalendarX}>Signup is closed because the event was cancelled.</Notice>;
  } else {
    action = started ? (
      <Notice icon={Lock}>Signup is closed because the event has started.</Notice>
    ) : (
      <JoinButton key={event.signupOpensAt} event={event} full={full} onLocked={setLocked} />
    );
  }

  return (
    <section aria-label="Spots and signup" className="flex flex-col gap-2">
      {/* Always mounted, so a screen reader announces what arrives in it. */}
      <p role="status" className={showLapsed ? 'text-sm font-semibold' : 'sr-only'}>
        {showLapsed ? 'Your offer expired. The spot went to the next person in line.' : news}
      </p>
      {action}
    </section>
  );
}

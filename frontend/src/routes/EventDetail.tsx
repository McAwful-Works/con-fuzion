import { Flag, Pencil, Users, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { ApiError } from '../api/client';
import { useCancelEvent, useEvent, type Event } from '../api/events';
import { ConfirmPanel } from '../components/ConfirmPanel';
import { ErrorState } from '../components/ErrorState';
import { focusAfter, focusIsFree } from '../components/focus';
import { Skeleton } from '../components/Skeleton';
import { AddToCalendar, useCanAddToCalendar } from '../features/events/AddToCalendar';
import { EventFacts } from '../features/events/EventFacts';
import { EventHero } from '../features/events/EventHero';
import {
  CANCELLED_NOTE,
  useCancelOutcome,
  useHasEnded,
  type Reload,
} from '../features/events/useHasEnded';
import { ReportSheet } from '../features/reports/ReportSheet';
import { AttendeeList, LockedGuestList } from '../features/rsvp/AttendeeList';
import { useStandingNews } from '../features/rsvp/news';
import { RsvpPanel } from '../features/rsvp/RsvpPanel';
import { useOnline } from '../features/rsvp/useOnline';
import { usePageTitle } from '../components/shell/usePageTitle';
import { Bdi } from '../components/Bdi';
import { isolate } from '../components/isolate';

export function EventNotFound() {
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Event not found</h1>
      <p className="text-ink-muted">It may have been cancelled, or it isn’t shared with you.</p>
      <Link to="/" className="btn btn-secondary">
        Back to events
      </Link>
    </div>
  );
}

/**
 * The host's tools: Add to calendar, Edit, Change who can see it, and Cancel behind a confirmation.
 * An event that has ended offers none of them.
 */
function HostActions({ event, load }: { event: Event; load: Reload }) {
  const cancel = useCancelEvent(event.id);
  const calendar = useCanAddToCalendar(event);
  const ended = useHasEnded(event);
  // A cancel waits for the event to load again, which says how it went. A cancelled event says so
  // itself, and has no tools. `load` is from the page's own query: a second reader would fetch again.
  const outcome = useCancelOutcome(load, cancel.isSuccess ? cancel.submittedAt : null);
  const said = outcome === CANCELLED_NOTE ? null : outcome;
  const [asked, setAsked] = useState(false);
  // As in `LeaveEvent`: a callback would close it before the page shows that the event is cancelled.
  const asking = asked && !cancel.isSuccess;
  const noteRef = useRef<HTMLParagraphElement>(null);
  const toolsRef = useRef<HTMLElement>(null);
  // The confirmation has gone, and any focus it had is on the button that opened it, or on nothing.
  useEffect(() => {
    if (said && focusIsFree(toolsRef.current)) noteRef.current?.focus();
  }, [said]);
  const edit = `/events/${event.id}/edit`;
  const note = said && (
    <p ref={noteRef} tabIndex={-1} role="status" className="font-medium">
      {said}
    </p>
  );

  // An open confirmation stays when the end passes, so that what happens if it's sent is said.
  if (ended && !asking) return note || null;
  return (
    <section ref={toolsRef} aria-label="Host actions">
      {asking && (
        <div ref={focusAfter(cancel.isPending || cancel.isSuccess, 'event-cancelled')}>
          <ConfirmPanel
            title={
              <>
                Cancel “<Bdi>{event.title}</Bdi>”?
              </>
            }
            confirmLabel="Cancel event"
            cancelLabel="Keep event"
            pending={cancel.isPending}
            error={cancel.error}
            onCancel={() => setAsked(false)}
            onConfirm={() => cancel.mutate()}
          >
            <p>
              The event is cancelled and drops out of everyone’s feed. Only you and the people who
              are going or waiting can still open it, and a cancelled event can’t be edited or
              brought back.
            </p>
          </ConfirmPanel>
        </div>
      )}
      <div hidden={asking}>
        <h2 className="mb-3 text-base font-extrabold max-lg:hidden">Your meetup</h2>
        {/* Phones show shorter labels; the full ones stay for screen readers. */}
        <div className="flex flex-wrap gap-2 lg:flex-col lg:gap-2.5">
          {calendar && (
            <AddToCalendar
              event={event}
              className="basis-full lg:basis-auto"
              buttonClassName="btn-secondary btn-sm lg:min-h-12"
            />
          )}
          <Link to={edit} className="btn btn-primary btn-sm flex-1 lg:min-h-12">
            <Pencil aria-hidden="true" className="size-4" />
            <span>
              Edit <span className="max-lg:sr-only">event</span>
            </span>
          </Link>
          <Link to={`${edit}#audience`} className="btn btn-secondary btn-sm flex-1 lg:min-h-12">
            <Users aria-hidden="true" className="size-4 max-lg:hidden" />
            <span className="whitespace-nowrap">
              <span className="max-lg:sr-only">Change</span>{' '}
              <span className="inline-block max-lg:first-letter:uppercase">who can see it</span>
            </span>
          </Link>
          <button
            type="button"
            className="btn btn-ghost btn-danger btn-sm lg:min-h-12"
            onClick={() => {
              cancel.reset();
              setAsked(true);
            }}
          >
            <X aria-hidden="true" className="size-4 max-lg:hidden" />
            <span>
              Cancel <span className="max-lg:sr-only">event</span>
            </span>
          </button>
        </div>
        {note}
      </div>
    </section>
  );
}

/** "Report event", for anyone but the host (D-015 rule 6: you can't report your own event). */
function ReportEvent({ event }: { event: Event }) {
  const [open, setOpen] = useState(false);
  // The button stays mounted, so focus has somewhere to return to when the sheet closes.
  return (
    <div className="space-y-3">
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <Flag aria-hidden="true" className="size-4" />
        Report event
      </button>
      {open && (
        <ReportSheet
          targetType="EVENT"
          targetId={event.id}
          label={
            <>
              “<Bdi>{event.title}</Bdi>”
            </>
          }
          blockable={event.host}
          onDone={() => setOpen(false)}
        />
      )}
    </div>
  );
}

function EventPage({ event, load }: { event: Event; load: Reload }) {
  const cancelled = event.status === 'CANCELLED';
  // Only the host and confirmed attendees get the list; anyone else would get a 404.
  const seesGuests = event.isHost || event.myStatus === 'CONFIRMED';
  // The host has no signup panel to say this. Their own cancel puts the focus on the card, so what's
  // left to announce is a cancel made elsewhere.
  const hostNews = useStandingNews(
    event.isHost ? (cancelled ? 'cancelled' : 'open') : null,
    null,
    'event-cancelled',
  );
  return (
    // `data-event-page` makes the shell's main column wider on desktop, and full height.
    <article
      data-event-page
      className="flex flex-1 flex-col gap-5 lg:grid lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start lg:gap-8"
    >
      <div className="min-w-0 space-y-5">
        <EventHero event={event} />
        {event.isHost && (
          <p role="status" className="sr-only">
            {hostNews}
          </p>
        )}
        {cancelled && (
          <div id="event-cancelled" className="card p-4">
            <p className="font-semibold">This event was cancelled.</p>
          </div>
        )}
        {event.isHost && event.hiddenReason && (
          <div role="status" className="card space-y-1 p-4">
            <p className="font-semibold">The moderators hid this event.</p>
            <p className="text-sm">
              Only you and the moderators can see it. People who were going can’t open it, and no
              one new can join. You can still edit or cancel it.
            </p>
            <p className="text-sm break-words">
              Reason: <Bdi>{event.hiddenReason}</Bdi>
            </p>
          </div>
        )}
        <EventFacts event={event} />
        {event.isHost && <AttendeeList event={event} />}
        {event.description && (
          <section aria-labelledby="about-heading" className="space-y-2">
            <h2 id="about-heading" className="text-base font-extrabold">
              About
            </h2>
            <p dir="auto" className="leading-relaxed break-words whitespace-pre-wrap">
              {event.description}
            </p>
          </section>
        )}
        {!event.isHost &&
          (seesGuests ? <AttendeeList event={event} /> : <LockedGuestList event={event} />)}
        {!event.isHost && <ReportEvent event={event} />}
      </div>

      {/* The main action: a bar under the thumb on phones, a card beside the page on desktop. */}
      {!(event.isHost && cancelled) && (
        <div
          data-actionbar
          // `empty:hidden`: the host of an ended event has nothing to put in it.
          className="border-outline empty:hidden bg-bar bar-edge-in-page lg:card sticky short:static bottom-0 z-10 mt-auto -mb-6 max-h-[70dvh] short:max-h-none overflow-y-auto short:overflow-visible border-t-2 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] backdrop-blur has-[[data-calendar-menu]]:overflow-visible lg:top-8 lg:bottom-auto lg:m-0 lg:max-h-[calc(100dvh-4rem)] lg:p-5"
        >
          {event.isHost ? <HostActions event={event} load={load} /> : <RsvpPanel event={event} />}
        </div>
      )}
    </article>
  );
}

export function EventDetail() {
  const { eventId = '' } = useParams();
  const query = useEvent(eventId);
  const online = useOnline();
  const missing = query.error instanceof ApiError && [400, 404].includes(query.error.status);
  usePageTitle(
    missing
      ? 'Event not found'
      : query.data
        ? isolate(query.data.title)
        : query.isPending && online
          ? 'Meetup'
          : 'Something went wrong',
  );

  // Offline, React Query holds the request back instead of failing it, which would leave the skeleton
  // up. Say why; the event loads by itself once there's a connection.
  if (query.isPending && !online) return <ErrorState error={null} />;
  if (query.isPending) {
    return (
      <div
        data-event-page
        role="status"
        aria-label="Loading the event"
        className="w-full space-y-5"
      >
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (missing) {
    return <EventNotFound />;
  }
  // Only with nothing loaded: a failed background refetch keeps the page, and what's typed in it.
  if (!query.data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;

  // Keyed by event, so an open confirmation or tab never carries over to another one.
  return (
    <EventPage
      key={query.data.id}
      event={query.data}
      load={{
        data: query.data,
        dataUpdatedAt: query.dataUpdatedAt,
        errorUpdatedAt: query.errorUpdatedAt,
      }}
    />
  );
}

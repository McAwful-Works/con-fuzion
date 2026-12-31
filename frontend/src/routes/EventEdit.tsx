import { useEffect, useLayoutEffect, useState } from 'react';
import { Link, useLocation, useNavigationType, useParams } from 'react-router';
import { ApiError } from '../api/client';
import { useEvent, useUpdateEvent } from '../api/events';
import { ErrorState } from '../components/ErrorState';
import { useGoBack } from '../components/shell/useGoBack';
import { Skeleton } from '../components/Skeleton';
import { EventForm } from '../features/events/EventForm';
import { EventNotFound } from './EventDetail';
import { usePageTitle } from '../components/shell/usePageTitle';

export function EventEdit() {
  const { eventId = '' } = useParams();
  // Keyed by event, so one’s values, save or error never carry over to another.
  return <EditPage key={eventId} eventId={eventId} />;
}

/** How long the edit form waits for the fresh copy of the event before opening from the saved one. */
const FRESH_COPY_WAIT_MS = 5_000;

/** How far down each visit to an edit form was, by history entry. */
const scrolledTo = new Map<string, number>();

/**
 * Back to this form: `ScrollRestoration` puts the page back on arrival, while the form is still
 * loading and the page too short, so it's done again once the form is `open`.
 */
function useScrollBack(open: boolean) {
  const { key } = useLocation();
  const back = useNavigationType() === 'POP';
  // Read before arriving scrolls the page, which saves over it.
  const [saved] = useState(() => (back ? scrolledTo.get(key) : undefined));
  // A layout effect, so it stops before the next page moves the window.
  useLayoutEffect(() => {
    const save = () => scrolledTo.set(key, window.scrollY);
    window.addEventListener('scroll', save, { passive: true });
    return () => window.removeEventListener('scroll', save);
  }, [key]);
  useEffect(() => {
    if (open && saved) window.scrollTo(0, saved);
  }, [open, saved]);
}

function EditPage({ eventId }: { eventId: string }) {
  // After a save: back to the event, so Back from there doesn't return to this form.
  const leave = useGoBack(`/events/${eventId}`);
  const event = useEvent(eventId);
  const update = useUpdateEvent(eventId);
  // The form copies the event once, and a save replaces all of it (D-012). So it waits for the copy
  // that opening the page asks for, or a change made elsewhere would be written back. Set once the
  // form opens, which it then stays: whether it's filled from what was saved before.
  const [opened, setOpened] = useState<{ stale: boolean } | null>(null);
  const waiting = !event.isFetchedAfterMount && event.fetchStatus === 'fetching';
  // A connection that is up but doesn't answer would keep it waiting for minutes: after this long it
  // opens from the saved copy, with the same note as when the refresh fails.
  const [tired, setTired] = useState(false);
  const holding = waiting && !opened && event.data !== undefined;
  useEffect(() => {
    if (!holding) return;
    const timer = setTimeout(() => setTired(true), FRESH_COPY_WAIT_MS);
    return () => clearTimeout(timer);
  }, [holding]);
  if (!opened && event.data && (!waiting || tired)) {
    // Offline the request waits instead (`paused`), and the form opens from what's saved.
    setOpened({ stale: !event.isFetchedAfterMount || event.isError });
  }
  useScrollBack(opened !== null);
  const missing = event.error instanceof ApiError && [400, 404].includes(event.error.status);
  // Only the host can edit, and a cancelled event can't be.
  const notTheirs = opened !== null && event.data !== undefined && !event.data.isHost;
  usePageTitle(
    missing || notTheirs
      ? 'Event not found'
      : !event.isPending && !event.data
        ? 'Something went wrong'
        : opened && event.data?.status === 'CANCELLED'
          ? 'Event cancelled'
          : 'Edit meetup',
  );

  if (event.isPending) return <Skeleton className="h-64 w-full" />;
  if (missing) {
    return <EventNotFound />;
  }
  // A refetch that fails keeps the data, and the form with what was typed in it.
  if (!event.data) return <ErrorState error={event.error} onRetry={() => void event.refetch()} />;
  if (!opened) return <Skeleton className="h-64 w-full" />;

  const data = event.data;
  const back = `/events/${data.id}`;
  // Only the host can edit (anyone else gets the same "not found" the server would give).
  if (!data.isHost) return <EventNotFound />;
  // A cancelled event can't be edited (409).
  if (data.status === 'CANCELLED') {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-semibold">This event was cancelled</h1>
        <p>A cancelled event can’t be edited.</p>
        <Link to={back} className="btn btn-secondary">
          Back to the event
        </Link>
      </div>
    );
  }

  return (
    <EventForm
      event={data}
      defaultTimeZone={data.timeZone}
      submitLabel="Save changes"
      notice={
        opened.stale
          ? 'This event couldn’t be refreshed, so changes made to it elsewhere may be missing here.'
          : undefined
      }
      pending={update.isPending}
      error={update.error}
      onSubmit={(request, onSaved) =>
        update.mutate(request, {
          onSuccess: () => {
            onSaved();
            leave();
          },
        })
      }
    />
  );
}

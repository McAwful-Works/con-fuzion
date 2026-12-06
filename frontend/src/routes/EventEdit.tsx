import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { ApiError } from '../api/client';
import { useEvent, useUpdateEvent } from '../api/events';
import { ErrorState } from '../components/ErrorState';
import { useGoBack } from '../components/shell/useGoBack';
import { Skeleton } from '../components/Skeleton';
import { EventForm } from '../features/events/EventForm';
import { EventNotFound } from './EventDetail';

export function EventEdit() {
  const { eventId = '' } = useParams();
  // Keyed by event, so one’s values, save or error never carry over to another.
  return <EditPage key={eventId} eventId={eventId} />;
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
  if (!opened && event.data && !waiting) {
    // Offline the request waits instead (`paused`), and the form opens from what's saved.
    setOpened({ stale: !event.isFetchedAfterMount || event.isError });
  }

  if (event.isPending) return <Skeleton className="h-64 w-full" />;
  if (event.error instanceof ApiError && [400, 404].includes(event.error.status)) {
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

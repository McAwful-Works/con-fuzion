import type { Event } from '../../api/events';
import { useNow } from '../rsvp/signup';
import { endTime } from './ics';

/** What a cancel says when the server left the event as it was, because it had already ended. */
export const ENDED_NOTE = 'The event had already ended, so nothing changed.';
/** What a cancel says when the event couldn't be loaded again to tell. */
export const UNKNOWN_NOTE = 'Done. If the event had already ended, nothing changed.';

/**
 * Whether a meetup is over, as the server decides it (D-012): its end, or 3 hours after its start
 * when it has none. Checked every 30 seconds, so a page left open changes when the end passes.
 * False while the event isn't known.
 */
export function useHasEnded(event: Pick<Event, 'startsAt' | 'endsAt'> | undefined): boolean {
  const now = useNow(30_000);
  return event !== undefined && now >= endTime(event);
}

interface Reload {
  data?: Pick<Event, 'status'>;
  dataUpdatedAt: number;
  errorUpdatedAt: number;
}

/**
 * How a cancel went, from the event as loaded again after it was answered (`since`): a cancel is a
 * 204 whether or not it changed anything (D-015 rule 11). Null until that load is in.
 */
export function cancelOutcome(event: Reload, since: number): string | null {
  const reloaded = event.dataUpdatedAt >= since;
  if (reloaded && event.data?.status === 'CANCELLED') return 'Event cancelled.';
  // The latest load failed, so the copy shown may be from before the cancel.
  if (event.errorUpdatedAt >= since && event.errorUpdatedAt > event.dataUpdatedAt) {
    return UNKNOWN_NOTE;
  }
  return reloaded ? ENDED_NOTE : null;
}

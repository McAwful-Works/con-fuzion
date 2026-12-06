import type { Event } from '../../api/events';
import { useNow } from '../rsvp/signup';
import { endTime } from './ics';

/** What a cancel says when the server left the event as it was, because it had already ended. */
export const ENDED_NOTE = 'The event had already ended, so nothing changed.';

/**
 * Whether a meetup is over, as the server decides it (D-012): its end, or 3 hours after its start
 * when it has none. Checked every 30 seconds, so a page left open changes when the end passes.
 * False while the event isn't known.
 */
export function useHasEnded(event: Pick<Event, 'startsAt' | 'endsAt'> | undefined): boolean {
  const now = useNow(30_000);
  return event !== undefined && now >= endTime(event);
}

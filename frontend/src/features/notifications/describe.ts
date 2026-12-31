import type { Notification } from '../../api/notifications';
import { browserTimeZone, clock, shownZone } from '../events/time';
import { formatDeadline } from '../rsvp/signup';
import { isolate } from '../../components/isolate';

type Change = NonNullable<Notification['payload']['changes']>[number];

const CHANGE_WORDS: Record<Change, string> = {
  START: 'the start time',
  END: 'the end time',
  LOCATION: 'the location',
};

/** "the start time", "the start time and the location", "the start time, the end time and the location". */
function listChanges(changes: Change[]): string {
  const words = changes.map((c) => CHANGE_WORDS[c]);
  if (words.length <= 1) return words[0] ?? 'the details';
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/**
 * A start in the zone the event page shows it in (`shownZone`). In the viewer's own for a notification
 * from before payloads had a zone (#175), or a zone this browser doesn't know.
 */
function formatStart(iso: string, timeZone: string | undefined, viewerZone: string): string {
  return clock(iso, shownZone(timeZone ?? '', viewerZone), true, true);
}

/**
 * What a notification says, from its payload (D-014 rule 8): the event title as it was when the
 * notification was made, plus what happened. No location or name is ever in a payload; `offerOpen`
 * (an offer that can still be answered) and `friendName` (who accepted an invite) are the Inbox's own
 * lookups. The name and the title are user text, so they only ever go into plain text. `viewerZone`
 * is `useViewerZone`'s.
 */
export function describeNotification(
  n: Notification,
  nowMs: number,
  offerOpen: boolean,
  friendName?: string,
  viewerZone = browserTimeZone(),
): string {
  const { eventTitle, offerExpiresAt, startsAt, timeZone, changes, reason } = n.payload;
  const title = eventTitle ? `“${isolate(eventTitle)}”` : 'An event';
  switch (n.type) {
    case 'SPOT_OFFERED': {
      const offered = `You were offered a spot in ${title}.`;
      if (!offerExpiresAt) return offered;
      if (Date.parse(offerExpiresAt) <= nowMs)
        return `${offered} The deadline was ${formatDeadline(offerExpiresAt)}.`;
      // Answered or lost: there's nothing left to accept.
      return offerOpen ? `${offered} Accept before ${formatDeadline(offerExpiresAt)}.` : offered;
    }
    case 'SPOT_CONFIRMED':
      return `You’re confirmed for ${title}.`;
    case 'EVENT_CHANGED':
      return `${title} changed: ${listChanges(changes ?? [])}.${
        startsAt ? ` It now starts ${formatStart(startsAt, timeZone, viewerZone)}.` : ''
      }`;
    case 'EVENT_CANCELLED':
      // A reason comes only with the host's copy of a moderator's cancel (D-015 rule 11).
      return reason
        ? `${title} was cancelled by the moderators. Reason: ${isolate(reason)}`
        : `${title} was cancelled.`;
    case 'EVENT_HIDDEN':
      return `${title} was hidden by the moderators. Only you and the moderators can see it now.${
        reason ? ` Reason: ${isolate(reason)}` : ''
      }`;
    case 'RSVP_REMOVED':
      return `You’re no longer on the list for ${title}.`;
    case 'REPORT_REVIEWED':
      return 'The moderators reviewed a report you sent. Thank you for telling us.';
    case 'REPORT_RECEIVED':
      return 'A new report is waiting for review.';
    case 'EVENT_REMINDER':
      return startsAt
        ? `${title} starts soon, ${formatStart(startsAt, timeZone, viewerZone)}.`
        : `${title} starts soon.`;
    case 'FRIEND_ACCEPTED':
      return friendName
        ? `${isolate(friendName)} accepted your friend invite.`
        : 'A friend invite you sent was accepted.';
    default:
      return 'You have a new notification.';
  }
}

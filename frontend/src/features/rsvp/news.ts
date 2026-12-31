import { useLayoutEffect, useRef, useState } from 'react';
import { formatDeadline } from './signup';

/** Where the viewer stands on a meetup, as its page shows it. */
export type Standing =
  | 'locked'
  | 'open'
  | 'confirmed'
  | 'waitlisted'
  | 'offered'
  | 'offerCancelled'
  | 'lapsed'
  | 'removed'
  | 'cancelled'
  | 'started';

/** A move up the waitlist is announced at most this often. */
export const MOVE_NEWS_MS = 60_000;

/** The place in line when waitlisted, the deadline when offered. */
type Detail = number | string | null;

function words(from: Standing, to: Standing, detail: Detail): string {
  switch (to) {
    case 'open':
      // After leaving, Join is back too, but signup didn't just open.
      return from === 'locked' ? 'Signup is open.' : '';
    case 'confirmed':
      return 'You’ve joined.';
    case 'waitlisted':
      return detail === null
        ? 'You’re waitlisted.'
        : `You’re waitlisted, number ${detail} in line.`;
    case 'offered':
      return typeof detail === 'string'
        ? `A spot is held for you. Accept before ${formatDeadline(detail)}.`
        : 'A spot is held for you.';
    case 'offerCancelled':
      return 'You were offered a spot, but this event was cancelled.';
    case 'removed':
      return 'You were removed from this event. You can’t rejoin it.';
    case 'cancelled':
      return 'This event was cancelled.';
    case 'started':
      return 'Signup is closed because the event has started.';
    default:
      // Nothing for 'locked'. For 'lapsed' the region shows its own words on screen.
      return '';
  }
}

/**
 * What a screen reader is told when `standing` or `detail` changes, for a live region that is always in
 * the page. Empty for the first value (`standing` is null until the server has said), and when a press has
 * just moved the focus to the element with the ID `stateId`, which says it.
 */
export function useStandingNews(
  standing: Standing | null,
  detail: Detail,
  stateId: string,
): string {
  const [news, setNews] = useState('');
  const last = useRef<{ standing: Standing; detail: Detail }>(null);
  const movedAt = useRef(-Infinity);

  // A layout effect, to see where the focus was before `passFocusOn` moves it.
  useLayoutEffect(() => {
    if (standing === null) return;
    const from = last.current;
    last.current = { standing, detail };
    if (!from || (from.standing === standing && from.detail === detail)) return;
    const text = words(from.standing, standing, detail);
    if (!text) return;

    const move = standing === 'waitlisted' && from.standing === standing && from.detail !== null;
    const wait = move ? Math.max(0, movedAt.current + MOVE_NEWS_MS - Date.now()) : 0;
    const before = document.activeElement;
    const timer = setTimeout(() => {
      if (move) movedAt.current = Date.now();
      const at = document.activeElement;
      // A button says what it does, not what happened.
      if (at !== before && at?.id === stateId && at.tagName !== 'BUTTON') return;
      setNews(text);
    }, wait);
    return () => {
      clearTimeout(timer);
      setNews('');
    };
  }, [standing, detail, stateId]);

  return news;
}

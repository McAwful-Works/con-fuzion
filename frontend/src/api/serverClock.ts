import { useSyncExternalStore } from 'react';

/**
 * What the server's clock says, learned without trusting the device's.
 *
 * An answer's `Date` header, minus the time on this tab's monotonic clock (`performance.now()`) when it
 * arrived, is how far the server's clock is ahead of that one. A fresh answer gives it, give or take the
 * second `Date` is rounded down to and the time the answer took to arrive. It can't come out too high,
 * but a copy the service worker saved keeps its old date and comes out too low, so the answers it can
 * save (`SAVED`) count only while no other answer has been seen, and then the highest one does. Every
 * other answer is live, and the latest of them replaces the value, so it follows the server's clock if
 * the two drift apart in a tab left open for days.
 *
 * The device's own clock (`Date.now()`) is not used at all, so a phone that is minutes or hours off
 * changes nothing. A browser that stops `performance.now()` while the device sleeps is the one thing
 * that can: the next live answer then raises the value by the whole sleep, so plans fetched before it
 * look older than they were. Whoever reads this must not trust a change of it while a fresh answer is
 * on its way (`useSavedPlansDate`). Until some answer has a `Date`, nothing is known: `-Infinity`.
 */
let live = -Infinity;
let saved = -Infinity;
const listeners = new Set<() => void>();

/** The answers the service worker can save (`runtimeCaching` in `vite.config.ts`); keep them in sync. */
const SAVED = /^\/(me|events\?(?:.*&)?scope=attending)(?:&|$)/;

/** Called with every API answer, for the `path` it was asked for (relative to `/api`). */
export function noteServerDate(response: Response, path: string): void {
  const difference = Date.parse(response.headers.get('Date') ?? '') - performance.now();
  if (Number.isNaN(difference)) return;
  const before = serverAhead();
  if (SAVED.test(path)) saved = Math.max(saved, difference);
  else live = difference;
  if (serverAhead() !== before) listeners.forEach((notify) => notify());
}

/** How far the server's clock is ahead of `performance.now()`, as far as it is known. */
export function serverAhead(): number {
  return live > -Infinity ? live : saved;
}

export function useServerAhead(): number {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    serverAhead,
    () => -Infinity,
  );
}

/** Forgets everything, for tests: each starts as a page that has heard nothing yet. */
export function forgetServerClock(): void {
  live = saved = -Infinity;
  listeners.forEach((notify) => notify());
}

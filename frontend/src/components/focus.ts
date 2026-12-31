import type { KeyboardEvent, MouseEventHandler } from 'react';

/** Holding Enter presses a button again and again, and one that keeps the focus would send each time it can. */
const ignoreRepeat = (e: KeyboardEvent) => {
  if (e.key === 'Enter' && e.repeat) e.preventDefault();
};

/**
 * Props for a button that waits for its own request. It ignores presses meanwhile, and isn't `disabled`,
 * which would take the focus off it. A submit button takes only `aria-disabled`: its form has to ignore
 * the second submit itself, since Enter in a field sends one too.
 */
export function whileSaving(saving: boolean, onClick: MouseEventHandler<HTMLButtonElement>) {
  return {
    'aria-disabled': saving || undefined,
    onClick: saving ? undefined : onClick,
    onKeyDown: ignoreRepeat,
  };
}

/** Whether the focus is on nothing, or inside `within`: taking it pulls nobody away from elsewhere. */
export function focusIsFree(within?: Element | null) {
  const at = document.activeElement;
  return !at || at === document.body || Boolean(within?.contains(at));
}

/**
 * For just before `gone` leaves the page: if it has the focus, `next` says what gets it once the page has
 * changed. Nothing happens if `gone` stays after all, or if something else has taken the focus by then.
 */
export function passFocusOn(gone: Element, next: () => Element | null) {
  if (!gone.contains(document.activeElement)) return;
  // React removes and adds everything in one go, so by the next microtask the page is as it will be.
  queueMicrotask(() => {
    if (gone.isConnected || !focusIsFree()) return;
    const to = next();
    if (!(to instanceof HTMLElement) || to === document.body) return;
    // A heading, a row or a status can't be focused without it.
    if (to.tabIndex < 0) to.tabIndex = -1;
    to.focus();
  });
}

/**
 * A `ref` for what a press takes off the page: a row's focus goes to the next row, and anything else's, or
 * the last row's, to the element with the ID `nextId`. `pressed` is whether it's this person's press that
 * is taking it away. The server can too, and that moves nobody.
 */
export function focusAfter(pressed: boolean, nextId: string) {
  return (el: HTMLElement | null) => () => {
    if (!pressed || !el) return;
    const row = el.matches('li') ? el.nextElementSibling : null;
    passFocusOn(el, () => (row?.isConnected ? row : document.getElementById(nextId)));
  };
}

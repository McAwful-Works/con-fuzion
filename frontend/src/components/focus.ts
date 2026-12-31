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

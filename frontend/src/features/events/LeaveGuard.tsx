import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { useBlocker } from 'react-router';

/** Set while a changed form is open: asks, and runs `leave` only if the answer is Leave. */
let askFirst: ((leave: () => void) => void) | undefined;

/**
 * Runs `leave`, which reloads the page, but asks first if that would lose a changed form. It asks in the
 * app's own dialog, because Safari on iPhone and iPad has no `beforeunload` and would just reload.
 */
export function leavePage(leave: () => void) {
  if (askFirst) askFirst(leave);
  else leave();
}

/**
 * Asks before a changed form is left: in a dialog for anywhere else in the app and for `leavePage`, and
 * in the browser's own words for its own reload or a closed tab. `saved` is set just before a save
 * navigates.
 */
export function LeaveGuard({ changed, saved }: { changed: boolean; saved: RefObject<boolean> }) {
  const titleId = useId();
  const textId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  /** What Leave runs when `leavePage` asked. */
  const [asked, setAsked] = useState<{ leave: () => void } | null>(null);
  /** Leave was the answer to `leavePage`, so the browser doesn't ask again. */
  const leaving = useRef(false);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      // A link to this same page keeps the form.
      changed && !saved.current && nextLocation.pathname !== currentLocation.pathname,
  );

  useEffect(() => {
    if (blocker.state !== 'blocked' && !asked) dialog.current?.close();
    // Blocked again while it's open, by another Back: older browsers throw on a second `showModal`.
    else if (!dialog.current?.open) dialog.current?.showModal();
  }, [blocker, asked]);

  useEffect(() => {
    if (!changed) return;
    const warn = (e: BeforeUnloadEvent) => {
      if (!saved.current && !leaving.current) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    askFirst = (leave) => (saved.current ? leave() : setAsked({ leave }));
    return () => {
      window.removeEventListener('beforeunload', warn);
      askFirst = undefined;
    };
  }, [changed, saved]);

  function stay() {
    setAsked(null);
    blocker.reset?.();
  }

  function leave() {
    if (!asked) return blocker.proceed?.();
    leaving.current = true;
    asked.leave();
  }

  return (
    <dialog
      ref={dialog}
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={textId}
      // Escape, or Back on Android, closes it without a button.
      onClose={stay}
      className="card text-ink backdrop:bg-scrim/60 m-auto w-[calc(100%-2rem)] max-w-md space-y-3 p-5"
    >
      <h2 id={titleId} className="text-xl font-extrabold">
        Leave without saving?
      </h2>
      <p id={textId}>What you’ve entered here will be lost.</p>
      <div className="flex flex-col gap-3 pt-1 sm:flex-row">
        {/* First, so it has the focus when the dialog opens. */}
        <button type="button" className="btn btn-secondary" onClick={stay}>
          Stay
        </button>
        <button type="button" className="btn btn-primary" onClick={leave}>
          Leave
        </button>
      </div>
    </dialog>
  );
}

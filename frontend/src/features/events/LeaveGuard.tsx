import { useEffect, useId, useRef, type RefObject } from 'react';
import { useBlocker } from 'react-router';

/**
 * Asks before a changed form is left: in a dialog for anywhere else in the app, and in the browser's
 * own words for a reload or a closed tab. `saved` is set just before a save navigates.
 */
export function LeaveGuard({ changed, saved }: { changed: boolean; saved: RefObject<boolean> }) {
  const titleId = useId();
  const textId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      // A link to this same page keeps the form.
      changed && !saved.current && nextLocation.pathname !== currentLocation.pathname,
  );

  useEffect(() => {
    if (blocker.state !== 'blocked') dialog.current?.close();
    // Blocked again while it's open, by another Back: older browsers throw on a second `showModal`.
    else if (!dialog.current?.open) dialog.current?.showModal();
  }, [blocker]);

  useEffect(() => {
    if (!changed) return;
    const warn = (e: BeforeUnloadEvent) => {
      if (!saved.current) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [changed, saved]);

  return (
    <dialog
      ref={dialog}
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={textId}
      // Escape, or Back on Android, closes it without a button.
      onClose={() => blocker.reset?.()}
      className="card text-ink backdrop:bg-scrim/60 m-auto w-[calc(100%-2rem)] max-w-md space-y-3 p-5"
    >
      <h2 id={titleId} className="text-xl font-extrabold">
        Leave without saving?
      </h2>
      <p id={textId}>What you’ve entered here will be lost.</p>
      <div className="flex flex-col gap-3 pt-1 sm:flex-row">
        {/* First, so it has the focus when the dialog opens. */}
        <button type="button" className="btn btn-secondary" onClick={() => blocker.reset?.()}>
          Stay
        </button>
        <button type="button" className="btn btn-primary" onClick={() => blocker.proceed?.()}>
          Leave
        </button>
      </div>
    </dialog>
  );
}

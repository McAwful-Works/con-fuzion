import { useEffect, useRef, useState } from 'react';
import { leavePage } from '../features/events/LeaveGuard';

const HOUR_MS = 60 * 60 * 1000;

/** Lets a waiting version take over, then calls `done`. */
function activate(waiting: ServiceWorker, done: () => void) {
  // A property, so that a second tap replaces the first one's.
  waiting.onstatechange = () => {
    if (waiting.state === 'activated') done();
  };
  waiting.postMessage({ type: 'SKIP_WAITING' });
}

/** Not now, after a Refresh that hasn't taken effect yet: the page stays. */
function cancel(waiting: ServiceWorker) {
  waiting.onstatechange = null;
}

/**
 * Says when a newer version of the app has been downloaded, and loads it on a tap (D-020). It watches the
 * service worker's registration itself: `vite-plugin-pwa`'s callbacks miss a second release in the same
 * tab, and never reload a tab that has been open since the first visit.
 */
export function UpdateNote() {
  const registration = useRef<ServiceWorkerRegistration>(undefined);
  /** The newest version this tab hasn't answered. */
  const [ready, setReady] = useState<ServiceWorker | null>(null);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const stop = new AbortController();
    const { signal } = stop;
    // Settles once some version is active, so a first visit's own install is never taken for an update.
    void navigator.serviceWorker.ready.then((found) => {
      if (signal.aborted) return;
      registration.current = found;

      const follow = () => {
        const worker = found.installing;
        const onChange = () => {
          if (worker?.state === 'installed') setReady(worker);
        };
        worker?.addEventListener('statechange', onChange, { signal });
      };
      setReady(found.waiting);
      follow();
      found.addEventListener('updatefound', follow, { signal });

      // The browser looks for a new version when a page loads. An installed app can stay open for days.
      let looked = Date.now();
      const look = () => {
        if (document.visibilityState !== 'visible' || !navigator.onLine) return;
        if (Date.now() - looked < HOUR_MS) return;
        looked = Date.now();
        found.update().catch(() => undefined);
      };
      document.addEventListener('visibilitychange', look, { signal });
    });
    return () => stop.abort();
  }, []);

  function refresh() {
    const reload = () => leavePage(() => window.location.reload());
    const waiting = registration.current?.waiting;
    // Another tab's Refresh, or an earlier one here that ended in Stay, has already switched versions.
    if (waiting) activate(waiting, reload);
    else reload();
  }

  function dismiss() {
    if (ready) cancel(ready);
    setReady(null);
  }

  return (
    <div
      className={
        ready
          ? 'border-line bg-surface-raised flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-2.5 lg:px-10'
          : undefined
      }
    >
      {/* Always there, because a screen reader announces a change inside a region it already knows. */}
      <p role="status" className="text-sm font-semibold">
        {ready && 'A new version of Con-Fuzion is ready.'}
      </p>
      {ready && (
        <div className="flex gap-2">
          <button type="button" className="btn btn-primary btn-sm" onClick={refresh}>
            Refresh
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={dismiss}>
            Not now
          </button>
        </div>
      )}
    </div>
  );
}

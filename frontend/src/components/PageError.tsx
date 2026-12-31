import { usePageTitle } from './shell/usePageTitle';

/**
 * What shows when a page throws while it renders (#228). Under the app's frame, so its navigation
 * still works, and going to another page clears it. Nothing from the error is shown (D-010), and it
 * needs no network: a reload comes from the service worker's copy when offline.
 */
export function PageError() {
  usePageTitle('Something went wrong');
  return (
    <div role="alert" className="border-line bg-surface-raised rounded-card border p-4">
      <p>This page couldn’t be shown. Reload to try again, or go to another page.</p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="btn btn-secondary mt-3"
      >
        Reload
      </button>
    </div>
  );
}
